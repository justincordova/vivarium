/**
 * useLabStore.ts — Laboratory mode's state and its worker handle
 * (SPEC §Laboratory).
 *
 * Separate from `useSimStore` because the experiment runs in its own worker with its
 * own lifecycle: the live world never waits on it, and closing the panel can throw the
 * whole experiment away. The only contact with the live world is a snapshot at the start
 * and, if the player adopts the variant, a `loadWorld` at the end.
 */

import type { SaveBlob } from "@sim/serialize";
import { useSimStore } from "@store/useSimStore";
import type { LabSample, LabSpec, LabVerdict } from "@worker/lab";
import type { LabCommand, LabEvent } from "@worker/protocol";
import { create } from "zustand";

export type LabStatus = "idle" | "starting" | "running" | "done" | "error";

interface LabState {
  open: boolean;
  status: LabStatus;
  spec: LabSpec | null;
  /** Ticks run since the fork. */
  elapsed: number;
  control: LabSample[];
  variant: LabSample[];
  verdicts: { control: LabVerdict; variant: LabVerdict } | null;
  /** The live world's tick when the current experiment forked from it. */
  forkTick: number | null;
  error: string | null;
  setOpen(open: boolean): void;
  start(spec: LabSpec): Promise<void>;
  cancel(): void;
  /** Replace the live world with the variant branch as it stands now. */
  adoptVariant(): void;
}

let worker: Worker | null = null;
/** The current experiment's id; replies carrying any other id are stale. */
let currentId = 0;
/** `worldEpoch` of the live world the current experiment forked from. */
let forkEpoch = 0;

function send(cmd: LabCommand): void {
  if (worker === null) {
    worker = new Worker(new URL("../worker/lab.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<LabEvent>) => onEvent(ev.data);
    worker.onerror = (ev) => {
      ev.preventDefault();
      worker?.terminate();
      worker = null;
      currentId++;
      // A crash after the player stopped the run is not their error to read.
      if (useLabStore.getState().status === "idle") return;
      useLabStore.setState({ status: "error", error: ev.message || "the laboratory stopped" });
    };
  }
  worker.postMessage(cmd);
}

function onEvent(msg: LabEvent): void {
  const set = useLabStore.setState;
  // A reply from an experiment the player has since cancelled or replaced.
  if (msg.id !== currentId || useLabStore.getState().status === "idle") return;
  switch (msg.t) {
    case "progress":
      set({ status: "running", elapsed: msg.elapsed, control: msg.control, variant: msg.variant });
      break;
    case "done":
      set({
        status: "done",
        elapsed: msg.elapsed,
        verdicts: { control: msg.control, variant: msg.variant },
      });
      break;
    case "variant":
      // Go idle first: the swap that follows is this experiment's own doing.
      cancelExperiment();
      set({ open: false });
      useSimStore.getState().loadWorld(msg.world);
      break;
    case "error":
      set({ status: "error", error: msg.reason });
      break;
  }
}

const EMPTY = {
  status: "idle" as LabStatus,
  spec: null,
  elapsed: 0,
  control: [],
  variant: [],
  verdicts: null,
  forkTick: null,
  error: null,
};

function cancelExperiment(): void {
  currentId++;
  if (worker !== null) worker.postMessage({ t: "cancel" } satisfies LabCommand);
  useLabStore.setState(EMPTY);
}

export const useLabStore = create<LabState>((set, get) => ({
  open: false,
  ...EMPTY,
  setOpen(open) {
    // Closing the panel stops an experiment still running (it is a question, not a
    // background job) but keeps a finished one, so a stray Esc doesn't throw away a
    // result that took a minute to compute. Nothing is ever persisted.
    if (!open && get().status !== "done") cancelExperiment();
    set({ open });
  },
  async start(spec) {
    const id = ++currentId;
    set({ ...EMPTY, status: "starting", spec });
    let world: SaveBlob;
    try {
      world = await useSimStore.getState().snapshotWorld();
    } catch (e) {
      if (id === currentId) {
        set({
          status: "error",
          error: e instanceof Error ? e.message : "could not copy the world",
        });
      }
      return;
    }
    // Cancelled (or restarted) while the snapshot was in flight.
    if (id !== currentId) return;
    // The snapshot reply is ordered after any swap the worker made before taking it, so
    // the epoch read now is the snapshot's own world.
    forkEpoch = useSimStore.getState().worldEpoch;
    set({ forkTick: world.tick });
    send({ t: "start", id, world, spec });
  },
  cancel() {
    cancelExperiment();
  },
  adoptVariant() {
    // World settings are locked in terrarium mode, and adopting changes one.
    const sim = useSimStore.getState();
    if (get().status !== "done" || sim.terrarium || sim.worldEpoch !== forkEpoch) return;
    send({ t: "variant" });
  },
}));

// The experiment is a fork of one particular world. Once that world is replaced (a new
// world, a load, a boot) its result describes a world that no longer exists — and
// "keep the changed world" would silently swap in a fork of the old one. A dead sim
// worker ends the experiment too: there is no live world left to compare against.
useSimStore.subscribe((sim, prev) => {
  const lab = useLabStore.getState();
  if (sim.workerCrashed && !prev.workerCrashed) {
    cancelExperiment();
    useLabStore.setState({ open: false });
    return;
  }
  // While "starting", the fork epoch isn't known yet: it is read when the snapshot lands.
  if (
    sim.worldEpoch !== prev.worldEpoch &&
    lab.status !== "idle" &&
    lab.status !== "starting" &&
    sim.worldEpoch !== forkEpoch
  ) {
    cancelExperiment();
    useLabStore.setState({
      status: "error",
      error: "The world was replaced, so this experiment no longer applies. Run it again.",
    });
  }
});
