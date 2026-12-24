/**
 * sim.worker.ts — the Web Worker that owns the authoritative `World` and runs the
 * tick loop off the main thread (SPEC.md §Architecture). It posts lean `frame`
 * snapshots every render step and `stats` every N ticks; a full `Creature` crosses
 * the boundary only in reply to `inspect`; a serialized world only on `snapshot`.
 *
 * Imports ONLY from `sim/` and `protocol.ts`/`frame.ts`. Never imports `render`/`ui`
 * (the layering direction is load-bearing). This file runs in a Worker global scope,
 * so it is not unit-tested directly — the testable logic lives in `frame.ts`; this
 * file is only message plumbing + the loop.
 */

import * as C from "@sim/constants";
import { recordHistory } from "@sim/history";
import { deserialize, type SaveBlob, serialize } from "@sim/serialize";
import { maxEnergy, maxHealth, maxHydration, tick } from "@sim/tick";
import { sanitizeTunables } from "@sim/tunables";
import type { Config, Creature, LineageEvent, World } from "@sim/types";
import { createWorld } from "@sim/world";
import { runCatchup, ticksOwed } from "./catchup";
import {
  applyClone,
  applyDelete,
  applyEditGenome,
  applyPaint,
  applySetParam,
  applySpawn,
  deathCause,
  eldestOfLineage,
  familyOf,
} from "./commands";
import {
  buildRenderFrame,
  buildStats,
  frameTransferables,
  lineageWorldEvent,
  numericTunables,
} from "./frame";
import { nextStep } from "./pacing";
import { Autosaver, idbStore, loadNewest, type Meta, type SaveResult } from "./persistence";
import type { Command, DeathCause, Event } from "./protocol";

/** How often (in ticks) to emit a `stats` message; frames emit every render step. */
const STATS_INTERVAL = 100;
/** Most ticks one `step` command may run (the UI's largest is 100). */
const MAX_STEP_TICKS = 10_000;
/** Most ticks per scheduled frame (the UI's fastest speed is 8). */
const MAX_TICKS_PER_FRAME = 64;
/** How often (in ticks) the watched creature's card is refreshed while the world runs. */
const WATCH_INTERVAL = 10;
/** Real-time autosave cadence, ms (wall-clock, independent of MS_PER_TICK/speed). */
const AUTOSAVE_INTERVAL_MS = 30_000;
/** How long after the last god-power or setting change the world is saved, ms. */
const EDIT_SAVE_DELAY_MS = 2_000;

let world: World | null = null;
let running = false;
let ticksPerFrame = 1;
/** Handle for the scheduled loop step, so pause/re-init can cancel it. */
let loopHandle: ReturnType<typeof setTimeout> | null = null;
/** When the current loop step was due (`performance.now()` ms); see `nextStep`. */
let stepDueAt = 0;

// ── Phase 5A persistence state ───────────────────────────────────────────────
/** The autosave coordinator (crash-safe rotating slots); null until the first boot. */
let autosaver: Autosaver | null = null;
/** The wall-clock autosave timer handle. */
let autosaveHandle: ReturnType<typeof setInterval> | null = null;
/** A pending save after an edit; restarted by each further edit. */
let editSaveHandle: ReturnType<typeof setTimeout> | null = null;
/** Whether the last autosave failed — so the first one to succeed again can say so. */
let autosaveFailing = false;
/** Whether offline catch-up replays owed ticks on boot (a user preference). */
let catchupEnabled = true;
/**
 * Monotonic boot token. `boot` is async (it awaits IndexedDB), so a later world-swap
 * command (`init`/`loadSave`/another `boot`) could be dequeued during that await. Each
 * such command bumps this; a boot that finds its token stale after the await bails,
 * rather than stomping the newer world/autosaver.
 */
let bootGen = 0;
/** The creature the inspector is showing, kept fresh by `postWatched`; null when none. */
let watchedId: number | null = null;
/** The watched creature itself and its last living reserves, to tell what it died of. */
let watched: { c: Creature; energy: number; hydration: number } | null = null;
/**
 * Counts world swaps that actually happened. The store keys "is this still the same
 * world?" (the Laboratory's fork) on it, so a refused import doesn't count as a swap.
 */
let worldGen = 0;

function post(msg: Event, transfer?: ArrayBuffer[]): void {
  // `self.postMessage` in a worker; the transfer list donates buffers (zero-copy).
  (self as unknown as Worker).postMessage(msg, transfer ?? []);
}

function emitFrame(): void {
  if (world === null) return;
  const frame = buildRenderFrame(world);
  post({ t: "frame", frame }, frameTransferables(frame));
}

function emitStats(): void {
  if (world === null) return;
  post({ t: "stats", stats: buildStats(world) });
}

/**
 * Send the watched creature's current state, or — if it has left the world — say so once
 * and stop watching. Without this the card froze at the click and kept describing a
 * creature that had long since moved on or died.
 */
function postWatched(removed = false): void {
  if (world === null || watchedId === null) return;
  const id = watchedId;
  const c = world.creatures.find((cr) => cr.id === id);
  if (c !== undefined) {
    noteWatched();
    const t = world.config.tunables;
    post({
      t: "creature",
      data: c,
      caps: { energy: maxEnergy(c, t), hydration: maxHydration(c, t), health: maxHealth(c, t) },
      family: familyOf(world, c),
    });
  } else {
    watchedId = null;
    let cause: DeathCause | null = null;
    if (removed) cause = "removed";
    else if (watched?.c.id === id) cause = deathCause(watched.c, watched);
    watched = null;
    post({ t: "creatureGone", id, tick: world.tick, cause });
  }
}

/** Remember the watched creature's reserves while it lives; death empties them. */
function noteWatched(): void {
  if (world === null || watchedId === null) return;
  if (watched?.c.id !== watchedId) {
    const c = world.creatures.find((cr) => cr.id === watchedId);
    if (c === undefined) return;
    watched = { c, energy: c.energy, hydration: c.hydration };
  } else if (watched.c.energy > 0 || watched.c.hydration > 0) {
    watched.energy = watched.c.energy;
    watched.hydration = watched.c.hydration;
  }
}

/** Tell the UI which world is running: its origin and current numeric tunables. */
function emitWorld(paramSeq?: number): void {
  if (world === null) {
    // No world to describe (mid-boot, or retired by a fault), but a slider send still
    // needs its acknowledgement or the store would stop trusting `world` replies.
    if (paramSeq !== undefined) post({ t: "paramAck", seq: paramSeq });
    return;
  }
  post({
    t: "world",
    gen: worldGen,
    origin: world.origin,
    tunables: numericTunables(world),
    paramSeq,
  });
}

/** A different world is now live (init, a successful load, a boot). */
function announceWorld(): void {
  worldGen++;
  emitWorld();
}

/**
 * A god-power or a setting changed the world: it no longer follows from its seed alone.
 * Re-announce it so the UI can drop the share link and show the edited badge.
 */
function markEdited(w: World): void {
  if (w.origin !== null) w.origin.edited = true;
  emitWorld();
  saveAfterEdit();
}

/**
 * One scheduled step: advance `ticksPerFrame` ticks, record history, then emit a
 * frame (and stats on the cadence). Steps are `MS_PER_TICK` apart at every speed — a
 * faster speed packs more ticks into each. Paced by setTimeout: a Worker has no rAF, and
 * the render cadence is the main thread's job.
 */
function step(): void {
  if (!running || world === null) {
    loopHandle = null;
    return;
  }
  if (!advance(world, ticksPerFrame)) {
    loopHandle = null;
    return;
  }
  emitFrame();
  if (world.tick % STATS_INTERVAL < ticksPerFrame) emitStats();
  if (world.tick % WATCH_INTERVAL < ticksPerFrame) postWatched();
  else noteWatched();

  const next = nextStep(stepDueAt, performance.now(), world.config.tunables.MS_PER_TICK);
  stepDueAt = next.dueAt;
  loopHandle = setTimeout(step, next.delay);
}

/**
 * Advance `n` ticks. Returns false if a tick threw — the world has then been retired by
 * `fault`, and the caller must not touch it again.
 */
function advance(w: World, n: number): boolean {
  try {
    for (let i = 0; i < n; i++) {
      // Every tick, not once a batch: the cause of a death is read from the reserves the
      // creature had just before it, and those change a lot over a 100-tick step.
      noteWatched();
      tick(w);
      recordHistory(w);
    }
    return true;
  } catch (e) {
    fault(e);
    return false;
  }
}

/**
 * A tick threw. Its half-applied mutations may have broken the closed ledgers, so the
 * world is no longer trustworthy and must never be persisted: autosave would otherwise
 * write it over the last good slot 30 seconds later, turning one bad tick into a
 * permanently corrupt save. Retire everything and tell the UI; a reload resumes from the
 * last good autosave. (Before this, the throw escaped `step()`, the loop silently died,
 * and the autosave timer kept writing the broken world.)
 */
function fault(e: unknown): void {
  bootGen++; // abandon any in-flight boot
  stop();
  stopAutosave();
  autosaver = null;
  world = null;
  post({ t: "fault", reason: e instanceof Error ? e.message : String(e) });
}

function start(): void {
  if (running || world === null) return;
  running = true;
  if (loopHandle === null) {
    stepDueAt = performance.now();
    step();
  }
}

function stop(): void {
  running = false;
  if (loopHandle !== null) {
    clearTimeout(loopHandle);
    loopHandle = null;
  }
}

function init(seed: number, config: Config): void {
  bootGen++; // supersede any in-flight async boot
  watchedId = null;
  watched = null;
  stop();
  stopAutosave();
  autosaver = newAutosaver(null);
  // The config arrived over postMessage (a structured clone the worker owns), and its
  // tunables may come from a hand-written share link — clamp before the sim reads them.
  sanitizeTunables(config.tunables);
  world = createWorld(seed, config);
  recordHistory(world);
  // Emit an initial frame + stats so the UI paints the cold world before play.
  announceWorld();
  emitFrame();
  emitStats();
  startAutosave();
  void saveNow();
}

/**
 * Load an imported save (Phase 5A.4): replace the live world with the deserialized
 * blob, repaint. `deserialize` throws on a malformed blob and the main thread's check is
 * only a shallow shape test, so this owns that failure: it deserializes first and keeps
 * the live world when the blob is unreadable (see the body).
 *
 * Mirrors `init`'s persistence reset: a fresh `Autosaver` (seeded null → the first save
 * writes slot A and flips meta cleanly) and a restarted autosave timer. Without this the
 * autosaver would keep the PRE-import meta, layering the imported world onto a stale
 * rotation pointer — a crash mid-way could then restore a pre-import world (silent data
 * divergence), and the imported world might never be autosaved at all.
 */
function loadSave(blob: SaveBlob): void {
  // Deserialize BEFORE tearing anything down. The main thread's `isSaveBlob` is a shallow
  // shape check (numeric `version` + defined `config`), so a structurally incomplete blob
  // — a hand-edited or truncated `.viv`, or one from a foreign build — reaches here and
  // makes `deserialize` throw. If that throw lands AFTER `stop()`/`stopAutosave()`, the
  // session is left with the autosave timer cleared and the autosaver retired but never
  // replaced: `saveNow` then hits the retired instance's `stopped` guard, which returns
  // "skipped" and is deliberately not surfaced as an error. Autosave would be silently
  // dead for the rest of the session and every tick since the last save lost on reopen.
  // Nothing is torn down until we hold a good world.
  let next: World;
  try {
    next = deserialize(blob);
  } catch (e) {
    // The live world, its history and its autosaver are untouched. Pause it so the
    // store's optimistic `running: false` (set when the import was dispatched) matches
    // the worker, and repaint so the blanked charts refill from the surviving world.
    stop();
    post({
      t: "persistError",
      kind: "import",
      reason: e instanceof Error ? e.message : "unreadable save",
    });
    emitFrame();
    emitStats();
    return;
  }
  bootGen++; // supersede any in-flight async boot
  watchedId = null;
  watched = null;
  stop();
  stopAutosave();
  world = next;
  // NOTE: deliberately do NOT call `recordHistory` here. `deserialize` restores
  // `world.history` verbatim from the blob — it already contains every sample up to
  // `blob.tick`, INCLUDING one AT blob.tick if it lands on a sample boundary. Calling
  // `recordHistory` again would append a DUPLICATE sample (and a duplicate
  // `rootPopSnapshots` entry / `lineageBoom` event) whenever blob.tick is a multiple of
  // HISTORY_SAMPLE_INTERVAL. The peer `boot` deserialize paths likewise omit it; only
  // `init`'s createWorld+recordHistory is a genuine first sample (tick 0).
  autosaver = newAutosaver(null);
  announceWorld();
  emitFrame();
  emitStats();
  startAutosave();
  void saveNow();
}

/**
 * Persistence-aware boot (Phase 5A): load the newest saved world, or create a fresh one
 * from seed+config; replay owed ticks if catch-up is enabled; then emit the first live
 * frame and start autosave. Async (IndexedDB); the message handler fires it and it owns
 * all its own errors — a storage failure degrades to a cold start, never a crash.
 */
async function boot(
  seed: number,
  config: Config,
  coldOpen?: SaveBlob,
  source: "auto" | "continue" | "cold-open" | "fresh" = "auto",
): Promise<void> {
  const gen = ++bootGen;
  watchedId = null;
  watched = null;
  stop();
  stopAutosave();
  // "fresh"/"cold-open" explicitly bypass the saved world (the landing screen chose a
  // specific source); "auto"/"continue" keep the historical load-newest precedence.
  const bypassSave = source === "fresh" || source === "cold-open";
  // Null the live world + autosaver synchronously BEFORE the IndexedDB await below (the
  // old autosaver was already retired by `stopAutosave()` above). Otherwise a `save`
  // forwarded from the main thread (e.g. `visibilitychange` while the tab hides) during
  // the await would call `saveNow`, see the PREVIOUS session's world + autosaver, and write
  // a stale world onto the rotation using a meta this boot is about to supersede — silently
  // clobbering a slot and desyncing the newest-pointer. With these nulled, an interleaved
  // `saveNow` no-ops (its `world === null` guard) until boot installs the freshly-loaded
  // world + meta-seeded autosaver.
  world = null;
  autosaver = null;

  let loadedRealTime: number | null = null;
  let loadedMeta: Meta | null = null;
  // Storage answered "I could not read", not "there is nothing here". A cold start is
  // still the only thing we can DISPLAY, but it must not be persisted over the slots.
  let storageUnreadable = false;
  if (!bypassSave) {
    try {
      const loaded = await loadNewest(idbStore);
      // A newer world-swap command arrived during the await → this boot is superseded.
      if (gen !== bootGen) return;
      if (loaded.status === "loaded") {
        world = loaded.world;
        loadedRealTime = loaded.lastSavedRealTime;
        loadedMeta = loaded.meta;
      } else if (loaded.status === "unreadable") {
        storageUnreadable = true;
      }
    } catch {
      if (gen !== bootGen) return;
      // `loadNewest` is documented never to throw, so reaching here means storage failed
      // in a way it did not model. Treat it as unreadable, NOT as an empty store: the
      // difference decides whether we are allowed to overwrite the user's world.
      storageUnreadable = true;
      world = null;
    }
  }
  if (world === null) {
    // No saved world (or it was bypassed). Land in the pre-evolved cold-open snapshot if
    // one was supplied (Phase 5B.2); otherwise a fresh founder start. `source: "fresh"`
    // forces founders even when a coldOpen blob is present. Catch-up does NOT apply to a
    // cold open (no lastSavedRealTime), so it appears immediately.
    if (coldOpen !== undefined && source !== "fresh") {
      try {
        world = deserialize(coldOpen);
      } catch {
        world = null;
      }
    }
    if (world === null) {
      sanitizeTunables(config.tunables); // see `init`
      world = createWorld(seed, config);
      recordHistory(world);
    }
  }

  // Seed the autosaver with the loaded meta so the first save rotates to the OLDER
  // slot and never overwrites the slot we just loaded from (a cold start seeds null →
  // rotation begins at slot A).
  //
  // When storage was UNREADABLE, leave it null: `saveNow` no-ops without an autosaver, so
  // this session runs unsaved rather than rotating a founder world over two slots that
  // probably still hold the user's evolved one. Losing an unsaved fresh start is
  // recoverable; overwriting an evolved world is not. Say so, since a silently unsaved
  // session is its own trap.
  if (storageUnreadable) {
    autosaver = null;
    autosaveFailing = true; // a later world that saves fine takes the warning down
    post({
      t: "persistError",
      kind: "storage",
      reason:
        "the saved world could not be read, or a newer version made it — autosave is off so it is not overwritten",
    });
  } else {
    autosaver = newAutosaver(loadedMeta);
  }

  // Offline catch-up: replay ticks owed since the save, capped, with progress. Capture
  // the tick BEFORE catch-up so the report can frame the window, and sink the events
  // fired during the replay into an unbounded array — `world.lineageEvents` is a bounded
  // ring that a dramatic catch-up can front-prune, so it can't back the report itself.
  const bootTick = world.tick;
  const awayEvents: LineageEvent[] = [];
  if (catchupEnabled && loadedRealTime !== null) {
    const owed = ticksOwed(world, loadedRealTime, Date.now());
    if (owed > 0) {
      post({ t: "catchupProgress", done: 0, total: owed });
      try {
        runCatchup(
          world,
          owed,
          (done, total) => post({ t: "catchupProgress", done, total }),
          undefined,
          awayEvents,
        );
      } catch (e) {
        // Same rule as a live tick: a half-replayed world must not be autosaved over the
        // good save it was loaded from. `fault` retires it; `ready` releases the overlay.
        fault(e);
        post({ t: "ready" });
        return;
      }
    } else {
      post({ t: "catchupProgress", done: 0, total: 0 });
    }
  } else {
    post({ t: "catchupProgress", done: 0, total: 0 });
  }

  // First live frame + stats, then signal the UI it may reveal the world.
  announceWorld();
  emitFrame();
  emitStats();

  // "While you were away" report (Phase 5A.3): the lineage events fired during the
  // replayed catch-up ticks, collected as they fired (immune to ring eviction). No
  // events (or no catch-up) ⇒ no report. Posted BEFORE `ready`, so the UI knows to hold
  // the world still instead of auto-playing ticks past the report's `nowTick`.
  if (awayEvents.length > 0) {
    post({
      t: "report",
      sinceTick: bootTick,
      nowTick: world.tick,
      events: awayEvents.map(lineageWorldEvent),
    });
  }
  post({ t: "ready" });

  startAutosave();
  // Keep the world just chosen (and any replayed ticks) now: closing the tab before the
  // first interval would otherwise bring the previous one back.
  void saveNow();
}

/**
 * Save now (crash-safe). Non-fatal. Only a genuine FAILURE posts `persistError` (with
 * the error detail); a `"skipped"` result is the in-flight guard working as designed
 * (e.g. rapid tab-switching forwarding `save` while the timer save is in flight) and
 * must NOT surface as an error.
 */
async function saveNow(): Promise<void> {
  if (world === null || autosaver === null) return;
  const saver = autosaver;
  reportSave(saver, await saver.save(world, Date.now()));
}

/** An autosaver whose coalesced trailing saves report like any other save. */
function newAutosaver(meta: Meta | null): Autosaver {
  const saver = new Autosaver(idbStore, meta);
  saver.onTrailingResult = (result) => {
    if (saver === autosaver) reportSave(saver, result);
  };
  return saver;
}

function reportSave(saver: Autosaver, result: SaveResult): void {
  if (result === "superseded") {
    autosaveFailing = true; // a later world that saves fine takes the warning down
    post({
      t: "persistError",
      kind: "superseded",
      reason:
        "another tab saved a world after this one did, so this tab stopped saving. Reload to continue from the saved world.",
    });
  } else if (result === "failed") {
    autosaveFailing = true;
    post({
      t: "persistError",
      kind: "autosave",
      reason: saver.lastError ?? "autosave failed",
    });
  } else if (result === "saved" && autosaveFailing) {
    // A transient failure (quota pressure, a busy disk) cleared itself: say so, or the
    // badge goes on claiming the world isn't being kept when it is again.
    autosaveFailing = false;
    post({ t: "persistRecovered" });
  }
}

function startAutosave(): void {
  if (autosaveHandle !== null) return;
  autosaveHandle = setInterval(() => {
    void saveNow();
  }, AUTOSAVE_INTERVAL_MS);
}

/** Save shortly after an edit settles, so closing the tab right after one keeps it. */
function saveAfterEdit(): void {
  if (editSaveHandle !== null) clearTimeout(editSaveHandle);
  editSaveHandle = setTimeout(() => {
    editSaveHandle = null;
    void saveNow();
  }, EDIT_SAVE_DELAY_MS);
}

function stopAutosave(): void {
  if (editSaveHandle !== null) {
    clearTimeout(editSaveHandle);
    editSaveHandle = null;
  }
  if (autosaveHandle !== null) {
    clearInterval(autosaveHandle);
    autosaveHandle = null;
  }
  // Retire the current autosaver instance so any queued trailing re-save is cancelled and
  // the abandoned instance can never flush a stale world after a fresh one takes over.
  // (The caller reassigns `autosaver` immediately after; a subsequent `.stop()` on the new
  // instance would be wrong, so retirement is tied to the timer-stop, which every
  // world-swap performs before installing the replacement.)
  autosaver?.stop();
}

/**
 * Advance exactly `n` ticks synchronously (single/N-step while paused), then repaint.
 * A no-op if running (the loop already advances time). Used by the `step` command.
 */
function stepTicks(n: number): void {
  if (world === null || running) return;
  // Capped: the loop is synchronous, so a crafted `step: 1e9` would hang the worker.
  const count = Number.isFinite(n) ? Math.min(MAX_STEP_TICKS, Math.max(0, Math.floor(n))) : 0;
  if (!advance(world, count)) return;
  emitFrame();
  emitStats();
  postWatched();
}

/**
 * Repaint after an out-of-loop god-power mutation so a paused world reflects the
 * change immediately. When running, the next scheduled `step` already repaints.
 */
function repaintIfPaused(): void {
  if (!running) {
    emitFrame();
    emitStats();
  }
}

/** Terrarium mode: whether god-powers are budgeted. Off → the Phase 3 sandbox, unchanged. */
let terrarium = false;

/**
 * Whether Terrarium would permit `cost` right now.
 *
 * With Terrarium off this is always true: the sandbox god-powers stay free, which is a
 * documented feature and not something the new mode is allowed to take away.
 */
function canAfford(world: World, cost: number): boolean {
  return !terrarium || world.influence >= cost;
}

/**
 * Debit `cost` influence. Call ONLY once the power has actually taken effect.
 *
 * God-powers can legitimately do nothing — a delete aimed at a creature that died since
 * the frame the click was hit-tested against, a drought on an already-dry cell, a flood
 * with a dry brush ring. Charging for those drains the steward's budget with no world
 * change and no feedback, so every call site checks `canAfford`, applies the power, and
 * debits only on success.
 *
 * Still atomic: the whole message handler is synchronous and the tick loop never yields,
 * so nothing can interleave between the check and the debit. The UI also disables an
 * unaffordable button, but that is a hint — this is the rule, so a command that arrives
 * anyway (a stale frame, a hand-crafted `postMessage`) cannot half-apply.
 */
function spend(world: World, cost: number): void {
  if (!terrarium) return;
  world.influence -= cost;
  // Stats ride a 100-tick cadence; without this the meter (and the affordability of the
  // next power) lagged the spend by up to a hundred ticks, or forever while paused.
  emitStats();
}

// Correctness note: god-power mutations are applied here, at a tick boundary, never
// mid-tick. That holds ONLY because `step`/`stepTicks` are fully synchronous and JS is
// single-threaded — a command can be dequeued between scheduled steps, never during a
// `tick()`. Do not make the tick loop yield (no `await`/microtask chunking inside a
// tick) or a command could land mid-resolve and break determinism/conservation.
self.onmessage = (ev: MessageEvent<Command>): void => {
  const cmd = ev.data;
  switch (cmd.t) {
    case "boot":
      catchupEnabled = cmd.catchupEnabled;
      // Fire-and-forget: `boot` handles storage failures internally (degrading to a
      // cold start). This terminal `.catch` is the last resort for an UNEXPECTED throw
      // in the post-load path (createWorld/deserialize/frame build) — without it the
      // promise would reject unhandled and the UI boot overlay would hang forever with
      // no `ready`. Surface it and still release the overlay.
      void boot(cmd.seed, cmd.config, cmd.coldOpen, cmd.source).catch((e) => {
        // `kind: "boot"` — this is a startup failure, not a failed save. Without it the
        // badge would blame autosave for a throw in createWorld/deserialize/frame-build.
        post({
          t: "persistError",
          reason: e instanceof Error ? e.message : String(e),
          kind: "boot",
        });
        post({ t: "ready" });
        // If a world loaded but boot threw AFTER installing the autosaver yet BEFORE
        // `startAutosave()` (e.g. a frame-builder throw), the session would otherwise run
        // with autosave permanently off and lose everything on reopen. Start it now
        // (idempotent) so a recovered world still persists.
        if (world !== null && autosaver !== null) startAutosave();
      });
      break;
    case "setCatchup":
      catchupEnabled = cmd.enabled;
      break;
    case "save":
      // "Autosave now" — forwarded from the main thread on `visibilitychange` (a
      // document event the worker cannot observe directly).
      void saveNow();
      break;
    case "init":
      init(cmd.seed, cmd.config);
      break;
    case "loadSave":
      loadSave(cmd.blob);
      break;
    case "play":
      start();
      break;
    case "pause":
      if (!running) break;
      stop();
      // The running loop sends these on a cadence; without a final one the HUD and the
      // card stay up to a hundred ticks behind the frozen world.
      emitStats();
      postWatched();
      void saveNow();
      break;
    case "speed": {
      // Guard against a non-finite value: `Math.max(1, Math.floor(NaN))` is NaN (a
      // classic JS footgun — NaN comparisons are always false, so the `1` does NOT
      // rescue it). With `ticksPerFrame = NaN`, the next `step()` runs zero ticks but
      // reschedules on the 1ms floor → a ~1kHz frame flood (full frame build +
      // postMessage per reschedule) that pins a core and starves the sim, reachable from
      // a hand-crafted share URL or devtools postMessage. Coerce anything invalid to 1.
      const n = Math.floor(cmd.ticksPerFrame);
      ticksPerFrame = Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_TICKS_PER_FRAME) : 1;
      break;
    }
    case "inspect": {
      // A click on a creature that died before this command arrived gets its
      // `creatureGone`, and the open card keeps being watched. Restoring here (rather
      // than having the store re-send) keeps the order atomic: a later click still wins.
      const previous = watchedId;
      watchedId = cmd.id;
      postWatched();
      if (cmd.id !== null && watchedId === null) watchedId = previous;
      break;
    }
    case "locate": {
      if (world === null) break;
      const id = eldestOfLineage(world, cmd.lineage);
      post({ t: "located", lineage: cmd.lineage, id });
      if (id !== null) {
        watchedId = id;
        postWatched();
      }
      break;
    }
    case "snapshot":
      if (world !== null) post({ t: "snapshot", world: serialize(world) });
      break;
    // ── Phase 3 god-powers + stepping (applied at the tick boundary) ────────────
    case "step":
      stepTicks(cmd.ticks);
      break;
    case "spawn": {
      if (world === null || !canAfford(world, C.INFLUENCE_COST_SPAWN)) break;
      const id = applySpawn(world, cmd.spec);
      if (id < 0) break; // rejected spec (non-finite field) — nothing spawned, no charge
      spend(world, C.INFLUENCE_COST_SPAWN);
      markEdited(world);
      // Watch the new creature so the UI auto-inspects it — otherwise a fresh spawn can
      // die before the visitor manages to click it (UI overhaul spawn fix).
      watchedId = id;
      postWatched();
      repaintIfPaused();
      break;
    }
    case "clone": {
      if (world === null || !canAfford(world, C.INFLUENCE_COST_SPAWN)) break;
      const id = applyClone(world, cmd.id);
      if (id < 0) break; // the original died before the command arrived
      spend(world, C.INFLUENCE_COST_SPAWN);
      markEdited(world);
      watchedId = id;
      postWatched();
      repaintIfPaused();
      break;
    }
    case "delete":
      if (world === null || !canAfford(world, C.INFLUENCE_COST_DELETE)) break;
      // Charge only if a creature was actually removed: the click is hit-tested against a
      // frame up to `ticksPerFrame` ticks stale, and deaths fire nearly every tick.
      if (applyDelete(world, cmd.id)) {
        spend(world, C.INFLUENCE_COST_DELETE);
        markEdited(world);
        if (cmd.id === watchedId) postWatched(true);
        repaintIfPaused();
      }
      break;
    case "editGenome":
      // Terrarium locks the sandbox-only tools: a free per-drag gene edit or physics
      // change would make the influence budget, and the score it protects, meaningless.
      if (terrarium) break;
      if (world !== null && applyEditGenome(world, cmd.id, cmd.patch)) {
        markEdited(world);
        // Refresh an open inspector immediately rather than on the next watch cadence.
        if (cmd.id === watchedId) postWatched();
        repaintIfPaused();
      }
      break;
    case "paint":
      if (world === null || !canAfford(world, C.INFLUENCE_COST_PAINT)) break;
      // Charge only if the field actually moved: a drought on an already-dry cell or a
      // flood with a dry ring moves nothing, and 40 influence is ~1000 ticks of refill.
      if (applyPaint(world, cmd.field, cmd.cell, cmd.delta, cmd.brush)) {
        spend(world, C.INFLUENCE_COST_PAINT);
        markEdited(world);
        repaintIfPaused();
      }
      break;
    case "terrarium":
      terrarium = cmd.on;
      repaintIfPaused();
      break;
    case "setParam":
      // Locked in Terrarium, as with editGenome above. Applied or refused, the reply
      // carries `seq` so the store knows which of its slider values are confirmed.
      if (!terrarium && world !== null && applySetParam(world, cmd.key, cmd.value)) {
        if (world.origin !== null) world.origin.edited = true;
        saveAfterEdit();
        repaintIfPaused();
      }
      emitWorld(cmd.seq);
      break;
  }
};
