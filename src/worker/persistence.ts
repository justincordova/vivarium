/**
 * persistence.ts — crash-safe rotating-slot autosave/restore over IndexedDB.
 *
 * The worker owns the World, so it owns persistence (SPEC.md §Persistence & Save Format).
 * This module is the storage plumbing only: it (de)serializes via the pure Phase-0.9
 * `serialize`/`deserialize` and reads/writes a key-value store. It imports NO DOM
 * lifecycle (the worker wires the ~30s timer + `visibilitychange`) and nothing from
 * `sim/` beyond the save format.
 *
 * **Crash safety (write-older-then-flip):** two world slots (`world:a`/`world:b`) and a
 * `meta` pointer. Each save writes the OLDER slot, then flips `meta.newest`. A crash
 * between the slot write and the meta flip leaves the previous newest slot intact and
 * valid — a crash loses at most one autosave, never the world (SPEC.md §Persistence).
 *
 * **Testability:** every function takes a `KeyValStore` (get/set), so tests inject an
 * in-memory store — Vitest runs in Node with no IndexedDB. The default store is backed
 * by `idb-keyval`.
 */

import { defaultConfig } from "@sim/config";
import { deserialize, SAVE_VERSION, type SaveBlob, serialize } from "@sim/serialize";
import type { World } from "@sim/types";
import { get as idbGet, set as idbSet } from "idb-keyval";

/** The minimal key-value surface persistence needs — satisfied by `idb-keyval` and by
 * an in-memory `Map` in tests. */
export interface KeyValStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

/** Storage keys (module-private constants — the two slots + the pointer). */
export const SLOT_A = "world:a";
export const SLOT_B = "world:b";
export const META_KEY = "meta";

/** Which slot is currently newest, plus the wall-clock + tick of that save. */
export interface Meta {
  newest: "a" | "b";
  /** Wall-clock ms at save time — the worker stamps it; `tick()` never reads it. */
  lastSavedRealTime: number;
  /** The world tick at save time (for progress display / diagnostics). */
  savedTick: number;
  /**
   * World size at save time. Stamped into `meta` (not read from the slot) so the landing
   * screen can tell a pre-rebalance world from a current one without deserializing a
   * multi-megabyte blob — the whole point of `hasSavedWorld` reading only this pointer.
   *
   * Optional because saves written before this field existed do not have it. That absence
   * is itself the signal: every such save predates the 400×400 rebalance
   * (`docs/findings/world-scale-oscillation.md`), so a missing value means "stale".
   */
  worldWidth?: number;
}

/** The default store, backed by `idb-keyval` (used in the browser worker). */
export const idbStore: KeyValStore = {
  get: <T>(key: string): Promise<T | undefined> => idbGet<T>(key),
  set: (key: string, value: unknown): Promise<void> => idbSet(key, value),
};

function slotKey(which: "a" | "b"): string {
  return which === "a" ? SLOT_A : SLOT_B;
}

/** A loaded, validated save: the live World, the wall-clock it was saved at, and the
 * `meta` it came from (so the Autosaver can seed its rotation to the OLDER slot and
 * never overwrite the freshly-loaded newest slot on the first save). */
export interface Loaded {
  world: World;
  lastSavedRealTime: number;
  meta: Meta;
}

/**
 * The outcome of a load attempt. `absent` and `unreadable` are deliberately DISTINCT:
 * both leave the caller without a world, but only `absent` means it is safe to start
 * writing saves. See `loadNewest`.
 */
export type LoadResult =
  ({ status: "loaded" } & Loaded) | { status: "absent" } | { status: "unreadable" };

function isFromNewerBuild(blob: SaveBlob | undefined): boolean {
  return typeof blob?.version === "number" && blob.version > SAVE_VERSION;
}

/** Validate + deserialize a candidate blob; returns null if it is unusable. */
function tryLoadBlob(blob: SaveBlob | undefined): World | null {
  if (blob === undefined || blob === null) return null;
  // A version too new to understand, or a structurally-empty blob, is unusable.
  if (typeof blob.version !== "number") return null;
  if (blob.config === undefined || blob.config === null) return null;
  try {
    return deserialize(blob);
  } catch {
    return null;
  }
}

/**
 * Load the newest valid saved world. Reads `meta`, tries the `newest` slot, falls back to
 * the other slot on failure — never throws.
 *
 * Reports a THREE-way result because "there is no save" and "the save could not be read"
 * must not be collapsed into the same answer. Conflating them is silently destructive: on
 * a cold-start answer `boot` starts founders and seeds an Autosaver with no meta, whose
 * rotation writes slot `a` and then, one interval later, slot `b`. So a transient
 * IndexedDB failure on the POINTER read — disk pressure, an aborted transaction, an
 * eviction race — would permanently overwrite a perfectly intact evolved world inside
 * about a minute, with nothing surfaced to the user. The caller has to be able to tell
 * the difference and decline to write.
 */
export async function loadNewest(store: KeyValStore = idbStore): Promise<LoadResult> {
  let meta: Meta | undefined;
  try {
    meta = await store.get<Meta>(META_KEY);
  } catch {
    // The pointer is unreadable, but the SLOTS it points at may be perfectly intact.
    // Refuse to answer "no save", which would license overwriting them.
    return { status: "unreadable" };
  }
  if (meta === undefined) return { status: "absent" };

  const primary = meta.newest;
  const fallback: "a" | "b" = primary === "a" ? "b" : "a";
  let readFailed = false;
  for (const which of [primary, fallback]) {
    // Isolate each slot READ. `store.get` can reject rather than resolve undefined — an
    // IndexedDB read error under disk pressure, an aborted transaction, or a
    // structured-clone failure on a multi-megabyte slot. Letting that rejection escape the
    // loop skips the fallback slot entirely and throws out of a function documented to
    // never throw; `boot` then cold-starts founders over a world that was only
    // TRANSIENTLY unreadable, and the next two autosaves overwrite both slots. The
    // fallback exists for exactly this case, so a failed read must fall through to it.
    let blob: SaveBlob | undefined;
    try {
      blob = await store.get<SaveBlob>(slotKey(which));
    } catch {
      readFailed = true;
      continue;
    }
    // A newer build wrote this slot. This build cannot open it, but the newer one still
    // can, so it must not be replaced — not even by falling back to an older slot, whose
    // next save would land on this one.
    if (isFromNewerBuild(blob)) return { status: "unreadable" };
    const world = tryLoadBlob(blob);
    if (world !== null) {
      // Report the meta as if `which` is newest, so the Autosaver rotates to the OTHER
      // slot first — the first post-load save never overwrites the slot we loaded from.
      return {
        status: "loaded",
        world,
        // The loaded blob's own stamp: on a fallback load `meta`'s time belongs to the
        // newer, unreadable slot, and catch-up would owe one autosave interval too few.
        lastSavedRealTime:
          world.lastSavedRealTime > 0 ? world.lastSavedRealTime : meta.lastSavedRealTime,
        meta: { ...meta, newest: which },
      };
    }
  }
  // `meta` said a save exists but no slot produced a world. If a read REJECTED, the bytes
  // may still be fine and must not be overwritten; if every slot merely returned data that
  // failed to deserialize, the save really is unusable and may be replaced.
  return readFailed ? { status: "unreadable" } : { status: "absent" };
}

/**
 * Cheap existence check for a saved world — reads only the `meta` pointer, never a
 * (potentially large) world slot. Used by the landing screen to decide whether to offer
 * "Continue" (UI overhaul). A truthy meta implies at least one completed autosave.
 */
export async function hasSavedWorld(store: KeyValStore = idbStore): Promise<boolean> {
  try {
    return (await store.get<Meta>(META_KEY)) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Whether a saved world exists, and whether it was built at a world size the current
 * default no longer uses.
 *
 * World dimensions are serialized *per world*, so resuming an old save correctly keeps its
 * own size — silently resizing a running world would teleport every creature and break
 * continuity. The consequence is that a returning visitor stays in a pre-rebalance world
 * forever unless told, and the pre-rebalance world is the one that booms once, collapses
 * to a monoculture and can die outright (`docs/findings/world-scale-oscillation.md`). So
 * the landing screen says so and lets them choose, rather than silently serving a world we
 * know is broken or silently destroying their save.
 *
 * Reads only the `meta` pointer — never a world slot (see `hasSavedWorld`).
 *
 * An unreadable pointer answers `exists: true`, for the same reason `loadNewest` reports
 * "unreadable" rather than "absent": the landing would otherwise offer a one-click new
 * world (or auto-open a shared link) whose autosaves rotate over slots that may be intact.
 * Assuming a save keeps the replace-confirmation in front of the visitor; if they resume,
 * `boot` sees the unreadable store itself and turns autosave off.
 */
export async function savedWorldStatus(
  store: KeyValStore = idbStore,
  currentWorldWidth: number = defaultConfig.worldWidth,
): Promise<SavedWorldStatus> {
  try {
    const meta = await store.get<Meta>(META_KEY);
    if (meta === undefined) return { exists: false, stale: false, saved: null };
    // A save with no stamped width predates the field, and therefore predates the
    // rebalance that introduced it.
    return {
      exists: true,
      stale: meta.worldWidth !== currentWorldWidth,
      saved: savedMoment(meta),
    };
  } catch {
    return { exists: true, stale: false, saved: null };
  }
}

/** What the landing knows about a save without opening it. */
export interface SavedWorldStatus {
  exists: boolean;
  stale: boolean;
  /** The tick and wall-clock of the newest save, or null if unknown or implausible. */
  saved: { tick: number; at: number } | null;
}

function savedMoment(meta: Meta): { tick: number; at: number } | null {
  const { savedTick: tick, lastSavedRealTime: at } = meta;
  if (!Number.isFinite(tick) || tick < 0 || !Number.isFinite(at) || at <= 0) return null;
  return { tick, at };
}

/**
 * Autosave `world` crash-safely: write the OLDER slot, then flip `meta`. Stamps
 * `world.lastSavedRealTime` with `now` (the worker's wall-clock) — this is the one
 * place that value is written, and it never enters `tick()`. Returns the new `Meta`
 * (the caller caches it so it need not re-read `meta` every save), or null when
 * `stillCurrent` turned false during the slot write and `meta` was left alone. Pure
 * w.r.t. the store: all effects go through `store.set`.
 */
export async function autosave(
  store: KeyValStore,
  world: World,
  prevMeta: Meta | null,
  now: number,
): Promise<Meta>;
export async function autosave(
  store: KeyValStore,
  world: World,
  prevMeta: Meta | null,
  now: number,
  stillCurrent: () => boolean,
): Promise<Meta | null>;
export async function autosave(
  store: KeyValStore,
  world: World,
  prevMeta: Meta | null,
  now: number,
  stillCurrent: () => boolean = () => true,
): Promise<Meta | null> {
  // First save (no prior meta) writes slot A; otherwise write whichever is older.
  const older: "a" | "b" = prevMeta === null ? "a" : prevMeta.newest === "a" ? "b" : "a";
  world.lastSavedRealTime = now;
  // Serialize SYNCHRONOUSLY before the first await, so the scheduled `tick()` loop (a
  // `setTimeout` macrotask) cannot mutate the World mid-serialization and produce a torn
  // save. `serialize` is a pure synchronous function — do NOT make it await/chunk, or
  // this structural guarantee breaks.
  const blob = serialize(world);
  const savedTick = world.tick;
  await store.set(slotKey(older), blob);
  // A world swap during the slot write has installed a fresh rotation; flipping `meta`
  // now would point it back at this abandoned world. The slot write itself is harmless —
  // the store applies writes in the order they were issued, so it landed before any of
  // the new rotation's writes.
  if (!stillCurrent()) return null;
  const meta: Meta = {
    newest: older,
    lastSavedRealTime: now,
    savedTick,
    worldWidth: world.config.worldWidth,
  };
  await store.set(META_KEY, meta);
  return meta;
}

/**
 * How a save attempt ended:
 *   - `"saved"`      — written + meta flipped.
 *   - `"skipped"`    — coalesced into the in-flight save's trailing re-save, or retired.
 *   - `"failed"`     — a storage/quota error; `lastError` holds the detail.
 *   - `"superseded"` — another tab has saved since this one did. This autosaver has
 *     retired itself, so the two tabs never take turns overwriting each other's world.
 */
export type SaveResult = "saved" | "skipped" | "failed" | "superseded";

/** Whether two metas describe the same save (`newest` differs after a fallback load). */
function sameSave(a: Meta, b: Meta): boolean {
  return a.lastSavedRealTime === b.lastSavedRealTime && a.savedTick === b.savedTick;
}

/**
 * A stateful autosave coordinator: holds the cached `Meta` and a single in-flight flag
 * so a `visibilitychange` save and a timer save never interleave a half-flip. The
 * worker owns one of these; the timer/visibility listeners call `save()`.
 */
export class Autosaver {
  private meta: Meta | null;
  private inFlight = false;
  /** Set when a save arrives mid-flight; drives exactly one coalesced re-save after. */
  private pendingResave: { world: World; now: number } | null = null;
  /**
   * Whether this instance has saved yet. Its first save CLAIMS the storage: opening a
   * world is a deliberate act, so the tab that did it last keeps the save. After that,
   * finding someone else's save means another tab has claimed it.
   */
  private claimed = false;
  /** Once stopped (on a world-swap), this instance performs no further writes. */
  private stopped = false;

  constructor(
    private readonly store: KeyValStore,
    initialMeta: Meta | null = null,
  ) {
    this.meta = initialMeta;
  }

  /** The last-known meta (e.g. from the boot load), for the worker to seed progress. */
  currentMeta(): Meta | null {
    return this.meta;
  }

  /**
   * Retire this autosaver: cancel any queued trailing re-save and reject future saves.
   * Called when the worker swaps worlds (boot/init/loadSave) so an ABANDONED autosaver
   * instance can't flush a stale world onto the new rotation after a fresh autosaver has
   * taken over — closing the same stale-write window the worker guards on the module side.
   */
  stop(): void {
    this.stopped = true;
    this.pendingResave = null;
  }

  /**
   * Save `world` now. If a save is already in flight, this call is COALESCED into a single
   * trailing re-save of the LATEST world rather than dropped: the last-chance
   * `visibilitychange` save must not be silently lost just because the 30s timer save
   * happened to be writing at that instant. The trailing save runs once after the
   * in-flight one settles, capturing the newest state (repeated mid-flight calls collapse
   * to one). Never throws; see `SaveResult` for the outcomes.
   */
  async save(world: World, now: number): Promise<SaveResult> {
    // A retired instance never writes (a world-swap has installed a fresh autosaver).
    if (this.stopped) return "skipped";
    if (this.inFlight) {
      // Remember the latest requested state; the running save re-runs once with it.
      this.pendingResave = { world, now };
      return "skipped";
    }
    this.inFlight = true;
    try {
      const onDisk = await this.store.get<Meta>(META_KEY);
      // Retired during the read. This also covers a tick that threw meanwhile: the world
      // is only serialized below, so a half-finished one must not get that far.
      if (this.stopped) return "skipped";
      if (onDisk !== undefined && (this.meta === null || !sameSave(onDisk, this.meta))) {
        if (this.claimed) {
          this.stop();
          return "superseded";
        }
        this.meta = onDisk; // rotate away from whatever is newest on disk
      }
      const meta = await autosave(this.store, world, this.meta, now, () => !this.stopped);
      if (meta === null) return "skipped";
      this.meta = meta;
      this.claimed = true;
      this.lastError = null;
      return "saved";
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      return "failed";
    } finally {
      this.inFlight = false;
      // Flush exactly one coalesced trailing save (which may itself coalesce further
      // arrivals), unless retired mid-flight. The original caller already returned, so the
      // outcome goes to `onTrailingResult` — a failed last-chance save must still surface.
      const pending = this.pendingResave;
      if (pending !== null && !this.stopped) {
        this.pendingResave = null;
        void this.save(pending.world, pending.now).then((r) => this.onTrailingResult?.(r));
      }
    }
  }

  /** Detail of the last failed save (e.g. a QuotaExceededError message), or null. */
  lastError: string | null = null;

  /** Receives the result of each coalesced trailing save, which no caller awaits. */
  onTrailingResult: ((result: SaveResult) => void) | null = null;
}
