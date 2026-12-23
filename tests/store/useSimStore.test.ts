import { beforeEach, describe, expect, it, vi } from "vitest";

// The store's worker wiring, driven through a fake Worker. Each test loads a fresh copy of
// the module so its private bookkeeping (param acks, dismissed card, stashed error) starts
// clean, exactly as it does on page load.

vi.mock("@worker/persistence", () => ({
  savedWorldStatus: () => Promise.resolve({ exists: false, stale: false, saved: null }),
}));

class FakeWorker {
  static last: FakeWorker | null = null;
  sent: { t: string; [k: string]: unknown }[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(cmd: { t: string }): void {
    this.sent.push(cmd);
  }
  terminate(): void {}
}

type Store = typeof import("../../src/store/useSimStore");

async function boot(): Promise<{ store: Store; worker: FakeWorker }> {
  vi.resetModules();
  vi.stubGlobal("Worker", FakeWorker);
  const store = await import("../../src/store/useSimStore");
  store.startWorker();
  const worker = FakeWorker.last;
  if (worker === null) throw new Error("no worker started");
  return { store, worker };
}

function emit(worker: FakeWorker, msg: unknown): void {
  worker.onmessage?.({ data: msg });
}

function origin(seed: number, edited = false): unknown {
  return { seed, config: {}, edited };
}

function stats(tick: number, population: Record<number, number>): unknown {
  return { tick, population, speciesCount: 1 };
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("sim store worker wiring", () => {
  it("keeps a dragged slider's value until the worker acknowledges the latest send", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    s.getState().setParam("MUT_GLOBAL", 2);
    s.getState().setParam("MUT_GLOBAL", 3);
    expect(worker.sent.filter((c) => c.t === "setParam").map((c) => c.seq)).toEqual([1, 2]);

    emit(worker, {
      t: "world",
      gen: 1,
      origin: origin(1),
      tunables: { MUT_GLOBAL: 2 },
      paramSeq: 1,
    });
    expect(s.getState().params.MUT_GLOBAL).toBe(3);

    emit(worker, {
      t: "world",
      gen: 1,
      origin: origin(1),
      tunables: { MUT_GLOBAL: 2.5 },
      paramSeq: 2,
    });
    expect(s.getState().params.MUT_GLOBAL).toBe(2.5);
  });

  it("ignores a late refresh for a card the visitor just closed", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "creature", data: { id: 7 }, caps: null, family: null });
    expect(s.getState().inspected?.id).toBe(7);

    s.getState().clearInspected();
    emit(worker, { t: "creature", data: { id: 7 }, caps: null, family: null });
    expect(s.getState().inspected).toBeNull();

    s.getState().inspect(7);
    emit(worker, { t: "creature", data: { id: 7 }, caps: null, family: null });
    expect(s.getState().inspected?.id).toBe(7);
  });

  it("turns the open card into an epilogue when its creature dies, and stops following", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "creature", data: { id: 4 }, caps: null, family: null });
    s.getState().setFollow(4);

    emit(worker, { t: "creatureGone", id: 9, tick: 50, cause: null });
    expect(s.getState().inspectedGoneAt).toBeNull();

    emit(worker, { t: "creatureGone", id: 4, tick: 60, cause: "hunger" });
    expect(s.getState().inspectedGoneAt).toBe(60);
    expect(s.getState().deathCause).toBe("hunger");
    expect(s.getState().followId).toBeNull();
  });

  it("queues one step at a time, however fast the key repeats", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    const steps = () => worker.sent.filter((c) => c.t === "step").length;
    s.setState({ running: false });
    s.getState().step(100);
    s.getState().step(100);
    expect(steps()).toBe(1);
    emit(worker, { t: "frame", frame: { tick: 100 } });
    s.getState().step(100);
    expect(steps()).toBe(2);
  });

  it("drops the old world's charts when a different world is announced", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    s.setState({ popHistory: [{ tick: 900, population: 5, species: 1 }] });
    emit(worker, { t: "world", gen: 7, origin: origin(1), tunables: {} });
    expect(s.getState().popHistory).toEqual([]);
  });

  it("drops the spotlight and adopts the seed only when the world itself changes", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "world", gen: 1, origin: origin(5), tunables: {} });
    expect(s.getState().seed).toBe(5);

    s.getState().spotlightLineage(3);
    s.getState().setSeed(99);
    emit(worker, { t: "world", gen: 1, origin: origin(5, true), tunables: {} });
    expect(s.getState().spotlight).toBe(3);
    expect(s.getState().seed).toBe(99);
    expect(s.getState().detached).toBe(true);

    emit(worker, { t: "world", gen: 2, origin: origin(6), tunables: {} });
    expect(s.getState().spotlight).toBeNull();
    expect(s.getState().seed).toBe(6);
    expect(s.getState().detached).toBe(false);
  });

  it("brings a standing error back once a transient one is dismissed", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "persistError", reason: "autosave off", kind: "storage" });
    emit(worker, { t: "persistError", reason: "bad file", kind: "import" });
    expect(s.getState().persistError).toBe("bad file");

    s.getState().dismissError();
    expect(s.getState().persistError).toBe("autosave off");
    expect(s.getState().persistErrorKind).toBe("storage");

    s.getState().dismissError();
    expect(s.getState().persistError).toBeNull();
  });

  it("clears an autosave failure when a later save succeeds", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "persistError", reason: "quota", kind: "autosave" });
    emit(worker, { t: "persistRecovered" });
    expect(s.getState().persistError).toBeNull();
  });

  it("lets nothing overwrite the reason a world stopped", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    s.getState().play();
    emit(worker, { t: "fault", reason: "tick threw" });
    expect(s.getState().workerCrashed).toBe(true);
    expect(s.getState().running).toBe(false);

    emit(worker, { t: "persistError", reason: "export timed out", kind: "export" });
    s.getState().dismissError();
    expect(s.getState().persistError).toBe("the simulation stopped: tick threw");

    const sentBefore = worker.sent.length;
    s.getState().play();
    expect(worker.sent.length).toBe(sentBefore);
    expect(s.getState().running).toBe(false);
  });

  it("holds the world still behind the away report and plays once it is dismissed", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "report", sinceTick: 0, nowTick: 500, events: [] });
    emit(worker, { t: "ready" });
    expect(s.getState().phase).toBe("live");
    expect(s.getState().running).toBe(false);

    s.getState().dismissReport();
    expect(s.getState().running).toBe(true);
    expect(worker.sent.at(-1)?.t).toBe("play");
  });

  it("restarts the population series when time runs backwards", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "stats", stats: stats(100, { 1: 3, 2: 4 }) });
    emit(worker, { t: "stats", stats: stats(200, { 1: 5 }) });
    expect(s.getState().popHistory.map((p) => p.population)).toEqual([7, 5]);

    emit(worker, { t: "stats", stats: stats(0, { 9: 2 }) });
    expect(s.getState().popHistory).toEqual([{ tick: 0, population: 2, species: 1 }]);
    expect(s.getState().topLineages).toEqual([9]);
  });

  it("ends the tour and frees the camera when the visitor picks a creature", async () => {
    const { store } = await boot();
    const s = store.useSimStore;
    s.getState().setTouring(true);
    s.getState().tourTo(7);
    expect(s.getState().followId).toBe(7);

    s.getState().inspect(3);
    expect(s.getState().touring).toBe(false);
    expect(s.getState().followId).toBeNull();
    s.getState().tourTo(8);
    expect(s.getState().followId).toBeNull();
  });

  it("drops the autosave-off warning once a replacement world is being saved", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "persistError", reason: "unreadable", kind: "storage" });
    emit(worker, { t: "persistRecovered" });
    expect(s.getState().persistError).toBeNull();
  });

  it("ends the tour with the world it was showing", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    s.getState().setTouring(true);
    s.getState().tourTo(7);
    s.getState().reinit();
    expect(s.getState().touring).toBe(false);

    s.getState().setTouring(true);
    s.getState().tourTo(7);
    emit(worker, { t: "fault", reason: "boom" });
    expect(s.getState().touring).toBe(false);
    expect(s.getState().followId).toBeNull();
  });

  it("forgets that a bloodline died out when another world begins", async () => {
    const { store, worker } = await boot();
    const s = store.useSimStore;
    emit(worker, { t: "world", gen: 1, origin: origin(1), tunables: {} });
    emit(worker, { t: "located", lineage: 4, id: null });
    expect(s.getState().lineageGone).toBe(4);
    emit(worker, { t: "world", gen: 2, origin: origin(1), tunables: {} });
    expect(s.getState().lineageGone).toBeNull();
  });
});
