/**
 * useSimStore.ts — the Zustand store: UI/sim-control state + the worker handle.
 *
 * The UI reads this store and sends commands; it NEVER calls `tick()` (SPEC.md
 * §Architecture — the layering direction is load-bearing). The worker owns the World.
 *
 * Frame-rate discipline: `frame` messages arrive every render step. Storing them in
 * reactive state would re-render React on every frame. Instead the latest frame lives
 * in a plain mutable ref (`latestFrame`) that the canvas rAF loop reads directly;
 * only LOW-frequency data (stats, the inspected creature, control flags) is reactive
 * Zustand state that components subscribe to.
 */

import { makeConfig } from "@sim/config";
import type { SaveBlob } from "@sim/serialize";
import type { Creature, WorldOrigin } from "@sim/types";
import { savedWorldStatus } from "@worker/persistence";
import type {
  Command,
  DeathCause,
  Event,
  Family,
  GenomePatch,
  PaintField,
  RenderFrame,
  SpawnSpec,
  StatsPayload,
  VitalCaps,
  WorldEvent,
} from "@worker/protocol";
import { create } from "zustand";
import { savePhoto } from "../ui/photo";
import {
  exportWorld as exportWorldFile,
  fetchColdOpen,
  importWorld as importWorldFile,
  parseHash,
  type ShareParams,
} from "../ui/share";
import { type LineagePoint, type LineageSample, lineageSeries } from "./lineageSeries";

/** Non-reactive latest render frame, written by the worker message handler, read by
 * the canvas rAF loop. Deliberately outside Zustand so frames don't trigger renders. */
export const latestFrame: { current: RenderFrame | null } = { current: null };

/** One point in the population time-series (accumulated as `stats` events arrive). */
export interface PopPoint {
  tick: number;
  population: number;
  species: number;
}

export type { LineagePoint };

/** How many stats points the population chart retains (a rolling window). */
const POP_HISTORY_MAX = 240;

/**
 * Every lineage's population at each retained stats sample, the raw input the speciation
 * chart is derived from. Kept out of reactive state: only the derived rows are rendered.
 */
let lineageSamples: LineageSample[] = [];

/** How many top lineages the speciation view plots (Phase 5C.2) — keeps it legible. */
const LINEAGE_PLOT_MAX = 6;

export type Speed = 1 | 2 | 4 | 8;

/** The active canvas interaction mode (god-power tools land in Phase 3B). */
export type Tool = "inspect" | "spawn" | "delete" | "paintWaterDown" | "paintWaterUp";

/** Offline catch-up progress while replaying owed ticks on boot (Phase 5A). */
export interface CatchupState {
  done: number;
  total: number;
}

/** The "while you were away" report (Phase 5A.3): drama that happened during catch-up. */
export interface Report {
  sinceTick: number;
  nowTick: number;
  events: WorldEvent[];
}

/** localStorage key for the "replay while I was away" preference. */
const CATCHUP_PREF_KEY = "vivarium:catchup";

/** localStorage key for the science-mode preference. */
const SCIENCE_PREF_KEY = "vivarium:science";

/** Read the catch-up preference (default ON). Guarded for non-DOM/test contexts. */
function readCatchupPref(): boolean {
  try {
    return localStorage.getItem(CATCHUP_PREF_KEY) !== "off";
  } catch {
    return true;
  }
}

function writeCatchupPref(enabled: boolean): void {
  try {
    localStorage.setItem(CATCHUP_PREF_KEY, enabled ? "on" : "off");
  } catch {
    // Non-DOM / storage-denied context — the pref is best-effort.
  }
}

/** localStorage key for the Terrarium-mode preference. */
const TERRARIUM_PREF_KEY = "vivarium:terrarium";

/** Read the Terrarium preference. Default OFF — the free sandbox god-powers are an
 * existing feature, so budgeting them must be opted into (SPEC §Terrarium). */
function readTerrariumPref(): boolean {
  try {
    return localStorage.getItem(TERRARIUM_PREF_KEY) === "on";
  } catch {
    return false;
  }
}

function writeTerrariumPref(enabled: boolean): void {
  try {
    localStorage.setItem(TERRARIUM_PREF_KEY, enabled ? "on" : "off");
  } catch {
    // Non-DOM / storage-denied context — the pref is best-effort.
  }
}

/** Read the science-mode preference. Default OFF — a newcomer must opt *in* to the
 * instrument, which is the entire point of the split. */
/**
 * Panels start hidden on a narrow screen, where the two docks would cover the whole
 * world; the user can open them any time. Not persisted — it is about this screen.
 */
function panelsFitByDefault(): boolean {
  try {
    return window.matchMedia("(min-width: 768px)").matches;
  } catch {
    return true;
  }
}

function readSciencePref(): boolean {
  try {
    return localStorage.getItem(SCIENCE_PREF_KEY) === "on";
  } catch {
    return false;
  }
}

function writeSciencePref(enabled: boolean): void {
  try {
    localStorage.setItem(SCIENCE_PREF_KEY, enabled ? "on" : "off");
  } catch {
    // Non-DOM / storage-denied context — the pref is best-effort.
  }
}

/** Which subsystem produced a `persistError`, so the badge can name the right one. */
export type PersistErrorKind =
  "autosave" | "import" | "export" | "boot" | "worker" | "storage" | "superseded";

/** One-off failures (a bad file, a failed download, a lost frame) that fade on their own;
 * the rest describe an ongoing condition and stay until resolved or dismissed. */
export function isTransientError(kind: PersistErrorKind): boolean {
  return kind === "import" || kind === "export" || kind === "worker";
}

/**
 * An ongoing error (autosave off, storage unreadable) hidden behind a one-off one. The
 * badge has one slot, and a transient error fades after a few seconds — without this, a
 * failed import would quietly erase the only warning that the world is not being saved.
 */
let standingError: { reason: string; kind: PersistErrorKind } | null = null;

/** Errors that mean the world is not being kept, until a save works again. */
function isSavingError(kind: PersistErrorKind): boolean {
  return kind === "autosave" || kind === "storage" || kind === "superseded";
}

function raiseError(reason: string, kind: PersistErrorKind): void {
  const s = useSimStore.getState();
  // After a crash the badge holds the crash reason, which nothing may overwrite: a late
  // export timeout would otherwise bury the one message that explains the frozen world.
  if (s.workerCrashed) return;
  if (!isTransientError(kind)) standingError = null;
  else if (s.persistError !== null && !isTransientError(s.persistErrorKind)) {
    standingError = { reason: s.persistError, kind: s.persistErrorKind };
  }
  useSimStore.setState({
    persistError: reason,
    persistErrorKind: kind,
    persistErrorSeq: s.persistErrorSeq + 1,
  });
}

interface SimState {
  running: boolean;
  speed: Speed;
  seed: number;
  /** Latest periodic stats (low-frequency — safe as reactive state). */
  stats: StatsPayload | null;
  /** Rolling population/species time-series for the always-visible charts. */
  popHistory: PopPoint[];
  /** Rolling per-lineage population time-series (Phase 5C.2 speciation view). */
  lineageHistory: LineagePoint[];
  /** The founder-lineage roots to plot (the current largest, by population). */
  topLineages: number[];
  /** The watched creature as the worker last reported it, or null. */
  inspected: Creature | null;
  /** The watched creature's capacities, reported alongside it (null when none). */
  inspectedCaps: VitalCaps | null;
  /** The watched creature's living family, reported alongside it (null when none). */
  inspectedFamily: Family | null;
  /**
   * Set when the watched creature left the world (died or was removed): the tick it was
   * last missed at. The card stays up as an epilogue, with its last known state.
   */
  inspectedGoneAt: number | null;
  /** Why the creature on the card died; null while it lives or when unknown. */
  deathCause: DeathCause | null;
  /** True once the worker has been created and `init` sent. */
  ready: boolean;
  /**
   * The live world's numeric tunables, as last reported by the worker (the sliders'
   * values). Updated optimistically by `setParam`, then corrected by the worker's reply.
   */
  params: Record<string, number>;
  /**
   * Where the live world came from (its seed + creation config), as reported by the
   * worker; `null` before the first world or for a save from before origins existed. The
   * share link and the seed label are derived from this, never from the seed input.
   */
  origin: WorldOrigin | null;
  /**
   * True once a god-power/live param change has detached the world from its shareable
   * URL (the URL encodes only the initial config; SPEC.md Task 3.1). Mirrors
   * `origin.edited`, so a refused power never sets it.
   */
  detached: boolean;
  /**
   * A shared `#seed=..` link that is waiting for the visitor to choose, because opening
   * it would replace an existing saved world. `null` once chosen (or if there is none).
   */
  sharedLink: ShareParams | null;
  /** Active canvas tool. */
  tool: Tool;
  /** Creature id the camera is locked to (follow-cam), or null. */
  followId: number | null;
  /** Whether the hands-free tour is choosing who to follow (ui/Tour.tsx). */
  touring: boolean;
  /** The lineage a "find" request last came back empty for (it has no one left), or null. */
  lineageGone: number | null;
  /**
   * The bloodline picked from the chronicle: its members are drawn at full strength and
   * everyone else is dimmed, so a lineage reads as a group, not just its eldest. Null = off.
   */
  spotlight: number | null;
  /** Non-null while offline catch-up is replaying owed ticks on boot (drives the overlay). */
  catchup: CatchupState | null;
  /** Whether offline catch-up replays owed ticks on reopen (a persisted user pref). */
  catchupEnabled: boolean;
  /** Last non-fatal persistence error (e.g. autosave failed), or null. Surfaced subtly. */
  persistError: string | null;
  /**
   * Which subsystem produced `persistError`, so the badge names the right one. Telling a
   * user "autosave failed" when their import was unreadable sends them to look at their
   * storage instead of their file.
   */
  persistErrorKind: PersistErrorKind;
  /** Bumped on every raised error, so a repeat of the same message restarts its fade. */
  persistErrorSeq: number;
  /**
   * Set when the worker itself died (an uncaught throw escaping its message handler).
   * Unlike `persistError` this is FATAL: the worker owns the World and the tick loop, so
   * world time has stopped for good and only a reload recovers. Tracked separately so the
   * badge does not misreport a dead simulation as a failed autosave.
   */
  workerCrashed: boolean;
  /** The "while you were away" report, shown after a catch-up with drama; null to dismiss. */
  report: Report | null;
  /**
   * UI lifecycle for the landing flow (UI overhaul): "landing" shows the front door,
   * "entering" is the boot/catch-up window, "live" is the running world. A shared-URL
   * deep link skips straight to "entering".
   */
  phase: "landing" | "entering" | "live";
  /**
   * The worker's count of real world swaps (new world, boot, a load that succeeded),
   * from its `world` replies. Anything holding a copy of the world — a Laboratory
   * experiment — compares against it.
   */
  worldEpoch: number;
  /** Whether a saved world exists (async-checked on mount) → gates the "Continue" button. */
  hasSave: boolean;
  /** Whether that check has answered; until it does, the landing treats a save as possible. */
  saveProbed: boolean;
  /**
   * Whether that save was built at a world size the current default no longer uses. World
   * size is per-world and is deliberately NOT migrated (resizing a live world would
   * teleport every creature), so a stale save resumes into the pre-rebalance world — the
   * one measured to collapse. The landing screen says so instead of silently serving it.
   */
  saveIsStale: boolean;
  /** When that save was written (tick + wall-clock), for the landing's "Resume" line. */
  savedAt: { tick: number; at: number } | null;
  /**
   * Science mode (Living World): OFF by default, showing a newcomer the world itself —
   * population, the event feed, a plain-language creature card. ON reveals the research
   * instrument: trait-variance/novelty readouts, the distribution + lineage charts, raw
   * lineage ids and the per-allele genome editors. Nothing is ever deleted by the toggle;
   * it only decides who has to look at it. Persisted, because it is a standing
   * preference about who the user is, not a per-session mode.
   */
  scienceMode: boolean;
  /** Whether the side docks (stats, controls, inspector, chronicle) are shown. */
  panelsOpen: boolean;
  /** Terrarium mode: god-powers cost influence and the world is scored. Default OFF. */
  terrarium: boolean;

  play(): void;
  pause(): void;
  toggle(): void;
  setSpeed(speed: Speed): void;
  step(ticks: number): void;
  inspect(id: number): void;
  clearInspected(): void;
  setSeed(seed: number): void;
  reinit(): void;
  /**
   * Boot the world from a chosen source (landing screen). Sends the `boot` command with
   * the source selector and moves to the "entering" phase; `ready` flips to "live".
   */
  bootWorld(source: "continue" | "cold-open" | "fresh" | "shared"): void;
  setParam(key: string, value: number): void;
  editGenome(id: number, patch: GenomePatch): void;
  spawn(spec: SpawnSpec): void;
  /** Place a genetic copy of a living creature beside it, and open its card. */
  clone(id: number): void;
  remove(id: number): void;
  paint(field: PaintField, cell: number, delta: number, brush?: number): void;
  setTool(tool: Tool): void;
  setFollow(id: number | null): void;
  /** Start the tour with a clear view, or end it and release the camera. */
  setTouring(on: boolean): void;
  /** The tour's own follow. Picking a creature any other way ends the tour. */
  tourTo(id: number): void;
  /** Find a living member of a founder lineage, then inspect and follow it. */
  locateLineage(lineage: number): void;
  /** Fade every creature outside bloodline `lineage`, without moving the camera. */
  spotlightLineage(lineage: number): void;
  /** Stop spotlighting a bloodline. */
  clearSpotlight(): void;
  setCatchupEnabled(enabled: boolean): void;
  setScienceMode(enabled: boolean): void;
  setPanelsOpen(open: boolean): void;
  setTerrarium(enabled: boolean): void;
  /** Close the report and let the world (paused while it was open) run. */
  dismissReport(): void;
  /** Hide the error badge (a reload is still the only cure for a crashed worker). */
  dismissError(): void;
  /** Export the current world as a gzipped `.viv.gz` download (Phase 5A.4). */
  exportWorld(): void;
  /** Download the canvas as a PNG; a failure shows the export badge. */
  takePhoto(): void;
  /** Import a `.viv.gz` file, replacing the live world (Phase 5A.4). */
  importWorld(file: File): Promise<void>;
  /** The live world, serialized (one request in flight at a time). */
  snapshotWorld(): Promise<SaveBlob>;
  /** Replace the live world with `blob` (import, or adopting a Laboratory branch). */
  loadWorld(blob: SaveBlob): void;
}

let worker: Worker | null = null;
/** Guards the one-time `visibilitychange` listener registration (see startWorker). */
let visibilityBound = false;

function send(cmd: Command): void {
  worker?.postMessage(cmd);
}

/**
 * The creature the visitor just closed. A refresh for it may already be in flight when
 * the card closes; without this it would land and reopen the card.
 */
let dismissedId: number | null = null;
/** Whether a `step` is still running in the worker (cleared by the frame it ends with). */
let stepPending = false;

/**
 * `setParam` sends and the worker's acknowledgements of them. While a send is
 * unacknowledged the slider keeps its optimistic value: a `world` reply to an earlier
 * drag step would otherwise snap it back mid-drag.
 */
let paramSent = 0;
let paramAcked = 0;

/** Pending export: resolved by the next `snapshot` event with the serialized world. */
let pendingSnapshot: ((blob: SaveBlob) => void) | null = null;

/**
 * Request the worker's current world snapshot as a `SaveBlob`. Serialized 1:1 with the
 * worker's `snapshot` reply, so only ONE may be in flight — a concurrent request rejects
 * (rather than overwriting the resolver, which would leak the first promise and resolve
 * the second against the wrong reply). A timeout rejects if no reply arrives (e.g. the
 * worker has no world yet) so the promise never hangs.
 */
function requestSnapshot(): Promise<SaveBlob> {
  if (pendingSnapshot !== null) {
    return Promise.reject(new Error("a world snapshot is already in progress"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingSnapshot = null;
      reject(new Error("snapshot request timed out"));
    }, 10_000);
    pendingSnapshot = (blob) => {
      clearTimeout(timer);
      resolve(blob);
    };
    send({ t: "snapshot" });
  });
}

export const useSimStore = create<SimState>((set, get) => ({
  running: false,
  speed: 1,
  seed: 1, // the Phase 1 gate seed — the world that oscillates and diversifies
  stats: null,
  popHistory: [],
  lineageHistory: [],
  topLineages: [],
  inspected: null,
  inspectedCaps: null,
  inspectedFamily: null,
  inspectedGoneAt: null,
  deathCause: null,
  ready: false,
  params: {},
  origin: null,
  detached: false,
  sharedLink: null,
  tool: "inspect",
  followId: null,
  touring: false,
  lineageGone: null,
  spotlight: null,
  catchup: null,
  catchupEnabled: readCatchupPref(),
  persistError: null,
  persistErrorKind: "autosave",
  persistErrorSeq: 0,
  workerCrashed: false,
  report: null,
  phase: "landing",
  worldEpoch: 0,
  hasSave: false,
  saveProbed: false,
  saveIsStale: false,
  savedAt: null,
  scienceMode: readSciencePref(),
  panelsOpen: panelsFitByDefault(),
  terrarium: readTerrariumPref(),

  play() {
    // The worker owns world time. Once it has crashed, `send` goes nowhere and no frame or
    // stat will ever arrive again — but `set({running:true})` would still flip the button
    // to "pause" over a frozen HUD, restoring the exact "stopped world that looks alive"
    // state `worker.onerror` exists to eliminate. Refuse rather than lie.
    if (get().workerCrashed) return;
    send({ t: "play" });
    set({ running: true });
  },
  pause() {
    send({ t: "pause" });
    set({ running: false });
  },
  toggle() {
    get().running ? get().pause() : get().play();
  },
  setSpeed(speed) {
    send({ t: "speed", ticksPerFrame: speed });
    set({ speed });
  },
  step(ticks) {
    // Stepping only makes sense while paused (the loop advances time otherwise), and never
    // against a dead worker.
    if (get().running || get().workerCrashed) return;
    // One at a time: a held key repeats faster than a long step runs, and the queue it
    // built would hold up play, inspect and save until it drained.
    if (stepPending) return;
    stepPending = true;
    send({ t: "step", ticks });
  },
  inspect(id) {
    if (get().touring) get().setTouring(false);
    dismissedId = null;
    send({ t: "inspect", id });
  },
  clearInspected() {
    dismissedId = get().inspected?.id ?? null;
    send({ t: "inspect", id: null });
    set({ inspected: null, inspectedGoneAt: null });
  },
  setSeed(seed) {
    // Guard against NaN/±Infinity from intermediate input states ("-", "1e") so a
    // degenerate seed never reaches `init` (which would seed a non-reproducible world).
    if (!Number.isFinite(seed)) return;
    set({ seed: Math.trunc(seed) });
  },
  reinit() {
    // Re-create the world on the current seed — a fresh, URL-attached world. The worker's
    // `init` pauses the fresh world (stop()), so reconcile `running` and reset ALL derived
    // series (population + lineage) so the charts don't show the previous world's data.
    // `origin`/`params`/`detached` follow from the worker's `world` reply.
    dismissedId = get().inspected?.id ?? null;
    send({ t: "init", seed: get().seed, config: makeConfig({}) });
    set({
      inspected: null,
      inspectedGoneAt: null,
      followId: null,
      touring: false,
      // Null `stats` too: it backs the Timeline scrubber and trait histogram. Without
      // this the previous world's whole-run timeline/traits stay on screen until the new
      // (paused) world emits its first stats — which never happens if the user doesn't
      // press play. Blank them so the charts reflect the new world immediately.
      stats: null,
      popHistory: [],
      lineageHistory: [],
      topLineages: [],
      running: false,
    });
  },
  bootWorld(source) {
    // A shared link is honoured once; a second "shared" boot has nothing to open.
    if (source === "shared" && get().sharedLink === null) return;
    // Move to the boot window immediately (the landing fades; the catch-up overlay may
    // show during "continue"). `ready` from the worker flips us to "live".
    set({ phase: "entering" });
    const link = source === "shared" ? get().sharedLink : null;
    if (link !== null) {
      set({ sharedLink: null, seed: link.seed });
      // Drop the hash once it has been honoured, so a reload resumes the (now saved)
      // shared world instead of offering to replace it with itself.
      if (typeof history !== "undefined" && typeof location !== "undefined") {
        history.replaceState(null, "", `${location.pathname}${location.search}`);
      }
    }
    const seed = link?.seed ?? get().seed;
    const config = makeConfig(link?.tunables ? { tunables: link.tunables } : {});
    const bootSource = source === "shared" ? "fresh" : source;
    const catchupEnabled = get().catchupEnabled;
    // "cold-open" needs the pre-evolved snapshot; "fresh"/"continue" don't. The fetch is
    // best-effort — on failure the worker cold-starts from founders (still a valid world).
    void (async () => {
      const coldOpen = source === "cold-open" ? ((await fetchColdOpen()) ?? undefined) : undefined;
      send({ t: "boot", seed, config, catchupEnabled, coldOpen, source: bootSource });
      // The worker starts every world with Terrarium off; re-assert the persisted
      // preference after boot, or a returning steward silently gets free god-powers.
      if (get().terrarium) send({ t: "terrarium", on: true });
    })().catch(() => {
      // Last resort for an unexpected postMessage throw — release to founders.
      send({ t: "boot", seed, config, catchupEnabled, source: "fresh" });
      if (get().terrarium) send({ t: "terrarium", on: true });
    });
  },
  setParam(key, value) {
    paramSent += 1;
    send({ t: "setParam", key, value, seq: paramSent });
    // Optimistic, so the slider tracks the pointer; the worker's `world` reply then
    // replaces it with the value actually applied (clamped into the legal range).
    set((s) => ({ params: { ...s.params, [key]: value } }));
  },
  // God-powers: `detached` is set by the worker's `world` reply, and only when the power
  // actually took effect — a refused or no-op power does not detach the world.
  editGenome(id, patch) {
    send({ t: "editGenome", id, patch });
  },
  spawn(spec) {
    if (get().touring) get().setTouring(false);
    // The worker watches (and opens a card for) the newborn; let that card through.
    dismissedId = null;
    send({ t: "spawn", spec });
  },
  clone(id) {
    if (get().touring) get().setTouring(false);
    dismissedId = null;
    send({ t: "clone", id });
  },
  remove(id) {
    send({ t: "delete", id });
  },
  paint(field, cell, delta, brush) {
    send({ t: "paint", field, cell, delta, brush });
  },
  setTool(tool) {
    set({ tool });
  },
  setFollow(id) {
    set({ followId: id });
  },
  setTouring(on) {
    if (on) {
      get().clearInspected();
      // Where the panels don't fit beside the world they would cover the creature.
      set({
        touring: true,
        spotlight: null,
        panelsOpen: get().panelsOpen && panelsFitByDefault(),
      });
    } else {
      set({ touring: false, followId: null });
    }
  },
  tourTo(id) {
    if (get().touring) set({ followId: id });
  },
  locateLineage(lineage) {
    if (get().touring) get().setTouring(false);
    dismissedId = null;
    set({ lineageGone: null, spotlight: lineage });
    send({ t: "locate", lineage });
  },
  clearSpotlight() {
    set({ spotlight: null });
  },
  spotlightLineage(lineage) {
    set({ spotlight: lineage });
  },
  setCatchupEnabled(enabled) {
    writeCatchupPref(enabled);
    send({ t: "setCatchup", enabled });
    set({ catchupEnabled: enabled });
  },
  setScienceMode(enabled) {
    writeSciencePref(enabled);
    set({ scienceMode: enabled });
  },
  setPanelsOpen(open) {
    set({ panelsOpen: open });
  },
  setTerrarium(enabled) {
    writeTerrariumPref(enabled);
    // The worker is the authority on spending; the store only mirrors the preference.
    send({ t: "terrarium", on: enabled });
    set({ terrarium: enabled });
  },
  dismissReport() {
    set({ report: null });
    get().play();
  },
  dismissError() {
    if (get().workerCrashed) return;
    const standing = standingError;
    standingError = null;
    set(
      standing === null
        ? { persistError: null }
        : { persistError: standing.reason, persistErrorKind: standing.kind },
    );
  },
  exportWorld() {
    // Ask the worker for a snapshot, then gzip + download it. A failure (concurrent
    // export, timeout, or gzip error) surfaces as a non-fatal error indicator rather
    // than an unhandled rejection.
    requestSnapshot()
      .then((blob) => exportWorldFile(blob))
      .catch((e: unknown) => {
        // `kind: "export"` — a failed download is not a failed autosave, and the badge
        // names the subsystem. Without it a double-clicked export (the second call
        // rejects with "already in progress") tells the user their world is not being
        // saved, which is both false and the most alarming thing the app can say.
        raiseError(e instanceof Error ? e.message : "export failed", "export");
      });
  },
  takePhoto() {
    void savePhoto(latestFrame.current?.tick ?? 0).then((saved) => {
      if (!saved) raiseError("the browser could not turn the world into a picture", "export");
    });
  },
  async importWorld(file) {
    let blob: SaveBlob;
    try {
      blob = await importWorldFile(file);
    } catch (e: unknown) {
      // A corrupt or wrong-type file → surface a non-fatal error, leave the world as-is.
      raiseError(e instanceof Error ? e.message : "import failed", "import");
      return;
    }
    get().loadWorld(blob);
  },
  snapshotWorld() {
    return requestSnapshot();
  },
  loadWorld(blob) {
    send({ t: "loadSave", blob });
    // The worker's `loadSave` pauses the loaded world (stop()), so reconcile `running` and
    // reset the derived series so the charts don't show the old world's data. Its origin
    // (and so the share link) arrives with the worker's `world` reply.
    dismissedId = get().inspected?.id ?? null;
    set({
      inspected: null,
      inspectedGoneAt: null,
      followId: null,
      touring: false,
      // Blank `stats` (timeline + trait histogram) so the old world's history doesn't
      // linger under the freshly imported, paused world. See `reinit` for the rationale.
      stats: null,
      popHistory: [],
      lineageHistory: [],
      topLineages: [],
      running: false,
    });
  },
}));

/**
 * Create the worker, wire its events into the store, and send `init` with the Phase 1
 * winning config on the gate seed. Idempotent — a second call is a no-op (guards the
 * React 18/19 StrictMode double-mount).
 */
export function startWorker(): Worker {
  if (worker !== null) return worker;
  worker = new Worker(new URL("../worker/sim.worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (ev: MessageEvent<Event>) => {
    const msg = ev.data;
    switch (msg.t) {
      case "frame":
        latestFrame.current = msg.frame;
        stepPending = false;
        break;
      case "stats": {
        const total = Object.values(msg.stats.population).reduce((a, b) => a + b, 0);
        const point: PopPoint = {
          tick: msg.stats.tick,
          population: total,
          species: msg.stats.speciesCount,
        };
        useSimStore.setState((s) => {
          // A tick going backwards means a re-init/load happened — reset the series.
          const prev = s.popHistory[s.popHistory.length - 1];
          const reset = prev !== undefined && point.tick < prev.tick;
          const base = reset ? [] : s.popHistory;
          const next = [...base, point];
          if (next.length > POP_HISTORY_MAX) next.splice(0, next.length - POP_HISTORY_MAX);

          // Per-lineage speciation view (Phase 5C.2). The series restarts with the
          // population one (a reset clears both, and so does any action that emptied it).
          const lbase = reset || s.lineageHistory.length === 0 ? [] : lineageSamples;
          lineageSamples = [...lbase, { tick: point.tick, population: msg.stats.population }];
          if (lineageSamples.length > POP_HISTORY_MAX) {
            lineageSamples.splice(0, lineageSamples.length - POP_HISTORY_MAX);
          }
          const { points: lnext, plotted } = lineageSeries(lineageSamples, LINEAGE_PLOT_MAX);

          return {
            stats: msg.stats,
            popHistory: next,
            lineageHistory: lnext,
            topLineages: plotted,
          };
        });
        break;
      }
      case "creature":
        if (msg.data.id === dismissedId) break;
        useSimStore.setState({
          inspected: msg.data,
          inspectedCaps: msg.caps,
          inspectedFamily: msg.family,
          inspectedGoneAt: null,
        });
        break;
      case "located":
        useSimStore.setState(
          msg.id === null
            ? { lineageGone: msg.lineage, spotlight: null }
            : { followId: msg.id, lineageGone: null },
        );
        break;
      case "creatureGone": {
        const s = useSimStore.getState();
        if (s.inspected?.id === msg.id) {
          useSimStore.setState({
            inspectedGoneAt: msg.tick,
            deathCause: msg.cause,
            // The camera has nothing left to follow.
            followId: s.followId === msg.id ? null : s.followId,
          });
        }
        // Otherwise a click landed on a creature that died before the worker saw it; the
        // worker keeps watching the open card, so there is nothing to do.
        break;
      }
      case "snapshot":
        // Fulfill a pending export request with the serialized world.
        if (pendingSnapshot !== null) {
          pendingSnapshot(msg.world);
          pendingSnapshot = null;
        }
        break;
      case "catchupProgress":
        // total 0 ⇒ no catch-up (fresh/same-session world) → no overlay.
        useSimStore.setState({
          catchup: msg.total > 0 ? { done: msg.done, total: msg.total } : null,
        });
        break;
      case "ready":
        // Boot (load + any catch-up) complete: dismiss the overlay, enter the live phase,
        // and auto-play so a visitor sees a living world immediately.
        // A pending report holds the world until it is dismissed (which plays).
        useSimStore.setState({ catchup: null, ready: true, phase: "live" });
        if (useSimStore.getState().report === null) useSimStore.getState().play();
        break;
      case "persistError":
        raiseError(msg.reason, msg.kind ?? "autosave");
        break;
      case "persistRecovered":
        if (standingError !== null && isSavingError(standingError.kind)) standingError = null;
        useSimStore.setState((s) =>
          isSavingError(s.persistErrorKind) && !s.workerCrashed ? { persistError: null } : {},
        );
        break;
      case "report":
        // Hold the world still while the report is up: it narrates what happened up to
        // `nowTick`, and the reveal should be of that world, not one that kept running
        // behind the panel. Dismissing it starts the clock again.
        useSimStore.getState().pause();
        useSimStore.setState({
          report: { sinceTick: msg.sinceTick, nowTick: msg.nowTick, events: msg.events },
        });
        break;
      case "paramAck":
        paramAcked = Math.max(paramAcked, msg.seq);
        break;
      case "world":
        if (msg.paramSeq !== undefined) paramAcked = Math.max(paramAcked, msg.paramSeq);
        useSimStore.setState((s) => ({
          // A stats message sent before the swap can land after the action that cleared
          // the charts; the swap itself is where the old world's series really ends.
          ...(msg.gen === s.worldEpoch
            ? {}
            : { stats: null, popHistory: [], lineageHistory: [], topLineages: [] }),
          worldEpoch: msg.gen,
          // Lineage ids belong to one world; a spotlight never carries over a swap.
          spotlight: msg.gen === s.worldEpoch ? s.spotlight : null,
          lineageGone: msg.gen === s.worldEpoch ? s.lineageGone : null,
          origin: msg.origin,
          params: paramAcked >= paramSent ? msg.tunables : s.params,
          detached: msg.origin?.edited ?? false,
          // A new world brings its own seed into the seed box; an edit to the same world
          // leaves whatever the visitor has typed there alone.
          seed:
            msg.origin !== null && msg.origin.seed !== s.origin?.seed ? msg.origin.seed : s.seed,
        }));
        break;
      case "fault":
        // The worker is alive but has retired its world — to the user that is the same
        // dead end as a crashed worker (world time has stopped; reload recovers), so it
        // takes the same fatal path rather than masquerading as a non-fatal badge.
        useSimStore.setState({
          workerCrashed: true,
          persistError: `the simulation stopped: ${msg.reason}`,
          running: false,
          touring: false,
          followId: null,
        });
        break;
    }
  };
  // A throw that escapes the worker's message handler has no other channel: nothing logs
  // it, and if it escaped `step()` it did so BEFORE the loop rescheduled itself, so world
  // time has stopped permanently. Without this the store would keep `running: true` and
  // the UI would show a "pause" button over a frozen HUD while `SimCanvas` redrew the same
  // dead frame at 60fps — a stopped world that looks alive, with no signal to reload.
  // Also release the boot overlay, so a crash during boot cannot hang it forever.
  worker.onerror = (e: ErrorEvent) => {
    useSimStore.setState({
      workerCrashed: true,
      persistError: e.message !== "" ? e.message : "the simulation worker stopped",
      running: false,
      touring: false,
      followId: null,
      catchup: null,
      ready: true,
      phase: "live",
    });
  };
  // A message that cannot be structured-cloned back out of the worker — the world keeps
  // running, but this frame/stat is lost, so surface it rather than dropping it silently.
  worker.onmessageerror = () => {
    raiseError("the simulation worker sent an unreadable message", "worker");
  };

  // Entry policy (UI overhaul):
  //   - A shared link (`#seed=..`) is an explicit intent to enter THAT world → skip the
  //     landing and boot straight into it (fresh from the shared seed, no cold open) —
  //     unless a saved world exists. A fresh boot rotates over the save slots, so opening
  //     a link would silently destroy the visitor's own world; then the landing asks.
  //   - Otherwise show the landing screen and let the visitor choose the source; the
  //     buttons call `bootWorld(...)`. We only probe whether a save exists so the landing
  //     can offer "Resume".
  const shared = typeof location !== "undefined" ? parseHash(location.hash) : null;
  useSimStore.setState({ sharedLink: shared });
  void savedWorldStatus()
    .then(({ exists, stale, saved }) => {
      useSimStore.setState({
        hasSave: exists,
        saveProbed: true,
        saveIsStale: stale,
        savedAt: saved,
      });
      // Only from the landing: the visitor may already have chosen a world while the
      // storage probe was in flight.
      const s = useSimStore.getState();
      if (shared !== null && !exists && s.phase === "landing") s.bootWorld("shared");
    })
    .catch(() => {
      // Could not tell whether a save exists: assume one, so nothing replaces it unasked.
      useSimStore.setState({ hasSave: true, saveProbed: true, saveIsStale: false });
    });

  // `visibilitychange` is a document (main-thread) event the worker cannot observe;
  // forward it as a `save` so the worker autosaves when the tab is hidden. Registered
  // exactly once behind its own guard (independent of the worker-creation guard above),
  // so a future worker teardown/re-create never stacks duplicate listeners.
  if (typeof document !== "undefined" && !visibilityBound) {
    visibilityBound = true;
    // Pasting a share link into this tab only changes the hash, which loads nothing.
    // Reload so it takes the same entry path (and asks before replacing a save).
    window.addEventListener("hashchange", () => {
      if (parseHash(location.hash) !== null) location.reload();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") send({ t: "save" });
    });
  }
  return worker;
}
