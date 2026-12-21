import { beforeEach, describe, expect, it, vi } from "vitest";

// The Laboratory store's lifecycle, driven through fake workers: the sim worker answers
// the snapshot and announces world swaps, the lab worker answers the experiment. Each
// test loads fresh module copies so the private experiment id and fork epoch start clean.

vi.mock("@worker/persistence", () => ({
  savedWorldStatus: () => Promise.resolve({ exists: false, stale: false, saved: null }),
}));

class FakeWorker {
  static all: FakeWorker[] = [];
  sent: { t: string; [k: string]: unknown }[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string; preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(cmd: { t: string }): void {
    this.sent.push(cmd);
  }
  terminate(): void {}
}

const SPEC = { key: "MUT_GLOBAL", value: 2, horizon: 2000 };
const BLOB = { tick: 500 };

async function boot() {
  vi.resetModules();
  FakeWorker.all = [];
  vi.stubGlobal("Worker", FakeWorker);
  const sim = await import("../../src/store/useSimStore");
  const lab = await import("../../src/store/useLabStore");
  sim.startWorker();
  const simWorker = FakeWorker.all[0];
  if (simWorker === undefined) throw new Error("no sim worker started");
  const emitSim = (msg: unknown) => simWorker.onmessage?.({ data: msg });
  emitSim({ t: "world", gen: 1, origin: null, tunables: {} });
  return { sim: sim.useSimStore, lab: lab.useLabStore, simWorker, emitSim };
}

/** Start an experiment and land the snapshot; returns the lab worker and the run id. */
async function startRun(ctx: Awaited<ReturnType<typeof boot>>) {
  const started = ctx.lab.getState().start(SPEC);
  expect(ctx.lab.getState().status).toBe("starting");
  ctx.emitSim({ t: "snapshot", world: BLOB });
  await started;
  const labWorker = FakeWorker.all[1];
  if (labWorker === undefined) throw new Error("no lab worker started");
  const start = labWorker.sent.find((c) => c.t === "start");
  const id = start?.id as number;
  const emitLab = (msg: object) => labWorker.onmessage?.({ data: { id, ...msg } });
  return { labWorker, id, emitLab };
}

const VERDICT = { health: {}, score: 1, extinctAt: null };

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("laboratory store", () => {
  it("forks from the snapshot, tracks progress and records the verdict", async () => {
    const ctx = await boot();
    const { labWorker, emitLab } = await startRun(ctx);
    expect(labWorker.sent[0]).toMatchObject({ t: "start", world: BLOB, spec: SPEC });
    expect(ctx.lab.getState().forkTick).toBe(500);

    emitLab({ t: "progress", elapsed: 100, control: [{ tick: 100 }], variant: [] });
    expect(ctx.lab.getState()).toMatchObject({ status: "running", elapsed: 100 });

    emitLab({ t: "done", elapsed: 2000, control: VERDICT, variant: VERDICT });
    expect(ctx.lab.getState().status).toBe("done");
    expect(ctx.lab.getState().verdicts).not.toBeNull();
  });

  it("ignores replies from an experiment that was cancelled", async () => {
    const ctx = await boot();
    const { labWorker, emitLab } = await startRun(ctx);
    ctx.lab.getState().cancel();
    expect(labWorker.sent.at(-1)?.t).toBe("cancel");
    emitLab({ t: "done", elapsed: 2000, control: VERDICT, variant: VERDICT });
    expect(ctx.lab.getState().status).toBe("idle");
  });

  it("keeps a finished result when the panel closes but stops a running one", async () => {
    const ctx = await boot();
    const run = await startRun(ctx);
    ctx.lab.getState().setOpen(true);
    run.emitLab({ t: "done", elapsed: 2000, control: VERDICT, variant: VERDICT });
    ctx.lab.getState().setOpen(false);
    expect(ctx.lab.getState().status).toBe("done");

    const second = await startRun(ctx);
    second.emitLab({ t: "progress", elapsed: 100, control: [], variant: [] });
    ctx.lab.getState().setOpen(false);
    expect(ctx.lab.getState().status).toBe("idle");
  });

  it("voids the experiment when the live world is replaced", async () => {
    const ctx = await boot();
    const { emitLab, labWorker } = await startRun(ctx);
    emitLab({ t: "done", elapsed: 2000, control: VERDICT, variant: VERDICT });

    ctx.emitSim({ t: "world", gen: 2, origin: null, tunables: {} });
    expect(ctx.lab.getState().status).toBe("error");
    expect(ctx.lab.getState().error).toMatch(/replaced/);

    ctx.lab.getState().adoptVariant();
    expect(labWorker.sent.some((c) => c.t === "variant")).toBe(false);
  });

  it("adopts the variant into the live world only after the run is done", async () => {
    const ctx = await boot();
    const { emitLab, labWorker } = await startRun(ctx);
    ctx.lab.getState().adoptVariant();
    expect(labWorker.sent.some((c) => c.t === "variant")).toBe(false);

    emitLab({ t: "done", elapsed: 2000, control: VERDICT, variant: VERDICT });
    ctx.lab.getState().setOpen(true);
    ctx.lab.getState().adoptVariant();
    expect(labWorker.sent.at(-1)?.t).toBe("variant");

    const variantWorld = { tick: 2500 };
    emitLab({ t: "variant", world: variantWorld });
    expect(ctx.lab.getState()).toMatchObject({ open: false, status: "idle" });
    expect(ctx.simWorker.sent.at(-1)).toMatchObject({ t: "loadSave", blob: variantWorld });

    // The swap the adoption causes is the lab's own doing, not a reason to report an error.
    ctx.emitSim({ t: "world", gen: 2, origin: null, tunables: {} });
    expect(ctx.lab.getState().status).toBe("idle");
  });

  it("refuses to adopt in terrarium mode, where world settings are locked", async () => {
    const ctx = await boot();
    const { emitLab, labWorker } = await startRun(ctx);
    emitLab({ t: "done", elapsed: 2000, control: VERDICT, variant: VERDICT });
    ctx.sim.setState({ terrarium: true });
    ctx.lab.getState().adoptVariant();
    expect(labWorker.sent.some((c) => c.t === "variant")).toBe(false);
  });

  it("ends the experiment and closes the panel when the sim worker dies", async () => {
    const ctx = await boot();
    await startRun(ctx);
    ctx.lab.getState().setOpen(true);
    ctx.emitSim({ t: "fault", reason: "boom" });
    expect(ctx.lab.getState()).toMatchObject({ open: false, status: "idle" });
  });

  it("reports a snapshot that could not be taken", async () => {
    const ctx = await boot();
    ctx.emitSim({ t: "fault", reason: "boom" });
    vi.useFakeTimers();
    try {
      const started = ctx.lab.getState().start(SPEC);
      await vi.runAllTimersAsync();
      await started;
    } finally {
      vi.useRealTimers();
    }
    expect(ctx.lab.getState().status).toBe("error");
  });
});
