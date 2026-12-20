/**
 * useLabStore.ts — Laboratory mode's state and its worker handle
 * (docs/designs/laboratory.md).
 *
 * Separate from `useSimStore` because the experiment runs in its own worker with its
 * own lifecycle: the live world never waits on it, and closing the panel can throw the
 * whole experiment away. The only contact with the live world is a snapshot at the start
 * and, if the player adopts the variant, a `loadWorld` at the end.
 */

import type { SaveBlob } from "@sim/serialize";
import { useSimStore } from "@store/useSimStore";
import { create } from "zustand";
import type { LabSample, LabSpec, LabVerdict } from "../worker/lab";
import type { LabCommand, LabEvent } from "../worker/protocol";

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

function send(cmd: LabCommand): void {
  if (worker === null) {
    worker = new Worker(new URL("../worker/lab.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<LabEvent>) => onEvent(ev.data);
    worker.onerror = (ev) => {
      ev.preventDefault();
      worker?.terminate();
      worker = null;
      currentId++;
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
      useSimStore.getState().loadWorld(msg.world);
      cancelExperiment();
      set({ open: false });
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
    // Closing the panel discards the experiment: it is a question, not a save.
    if (!open) cancelExperiment();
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
    send({ t: "start", id, world, spec });
  },
  cancel() {
    cancelExperiment();
  },
  adoptVariant() {
    // World settings are locked in terrarium mode, and adopting changes one.
    if (get().status !== "done" || useSimStore.getState().terrarium) return;
    send({ t: "variant" });
  },
}));
