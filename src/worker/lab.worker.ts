/**
 * lab.worker.ts — runs a Laboratory experiment off both the main thread and the sim
 * worker, so the live world keeps its frame rate and its autosave, and an experiment
 * can never touch the saved world (docs/designs/laboratory.md).
 *
 * Message plumbing + the chunked loop only; the experiment itself is `lab.ts`.
 */

import { serialize } from "@sim/serialize";
import { advanceLab, createLab, type Lab, verdict } from "./lab";
import type { LabCommand, LabEvent } from "./protocol";

/** Wall-clock budget per chunk before yielding, so `cancel` is honoured promptly. */
const CHUNK_MS = 60;
/** Ticks advanced between clock checks (both branches each tick). */
const TICKS_PER_CHECK = 10;

let lab: Lab | null = null;
/** The main thread's id for the current experiment, echoed on every reply. */
let labId = 0;
/** Bumped on every start/cancel so a superseded loop stops at its next chunk. */
let generation = 0;

function post(msg: LabEvent): void {
  (self as unknown as Worker).postMessage(msg);
}

function fail(e: unknown): void {
  lab = null;
  generation++;
  post({ t: "error", id: labId, reason: e instanceof Error ? e.message : String(e) });
}

function run(gen: number): void {
  if (gen !== generation || lab === null) return;
  const current = lab;
  let done = false;
  try {
    const until = performance.now() + CHUNK_MS;
    do {
      done = advanceLab(current, TICKS_PER_CHECK);
    } while (!done && performance.now() < until);
  } catch (e) {
    fail(e);
    return;
  }
  post({
    t: "progress",
    id: labId,
    elapsed: current.elapsed,
    control: current.control.samples,
    variant: current.variant.samples,
  });
  if (done) {
    post({
      t: "done",
      id: labId,
      elapsed: current.elapsed,
      control: verdict(current.control, current.elapsed),
      variant: verdict(current.variant, current.elapsed),
    });
    return;
  }
  setTimeout(() => run(gen), 0);
}

self.onmessage = (ev: MessageEvent<LabCommand>) => {
  const cmd = ev.data;
  switch (cmd.t) {
    case "start":
      generation++;
      labId = cmd.id;
      try {
        lab = createLab(cmd.world, cmd.spec);
      } catch (e) {
        fail(e);
        return;
      }
      run(generation);
      break;
    case "cancel":
      generation++;
      lab = null;
      break;
    case "variant":
      if (lab === null) {
        post({ t: "error", id: labId, reason: "no experiment to adopt" });
        return;
      }
      post({ t: "variant", id: labId, world: serialize(lab.variant.world) });
      break;
  }
};
