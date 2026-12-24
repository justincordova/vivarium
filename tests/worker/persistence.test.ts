/**
 * persistence.test.ts — rotating-slot autosave/restore crash-safety.
 *
 * Verifies the write-older-then-flip scheme (design: phase-5a-persistence): a crash
 * between the slot write and the meta flip must still load the prior slot, and both-
 * corrupt must fall back to a cold start (null), never throw. Uses an in-memory
 * `KeyValStore` — Vitest runs in Node with no IndexedDB. Node env; no DOM.
 */

import { makeConfig } from "@sim/config";
import { type SaveBlob, serialize } from "@sim/serialize";
import { tick } from "@sim/tick";
import { createWorld } from "@sim/world";
import { describe, expect, it } from "vitest";
import {
  Autosaver,
  autosave,
  hasSavedWorld,
  type KeyValStore,
  type Loaded,
  type LoadResult,
  loadNewest,
  META_KEY,
  type Meta,
  SLOT_A,
  SLOT_B,
  savedWorldStatus,
} from "../../src/worker/persistence";

/** A trivial in-memory key-value store standing in for `idb-keyval`. */
function memStore(): KeyValStore & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(key: string): Promise<T | undefined> => map.get(key) as T | undefined,
    set: async (key: string, value: unknown): Promise<void> => {
      map.set(key, value);
    },
  };
}

/** A store whose `set` throws on the Nth call — simulates a crash/quota mid-write. */
function crashingStore(
  throwOnCall: number,
): KeyValStore & { calls: number; map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  const s = {
    calls: 0,
    map,
    get: async <T>(key: string): Promise<T | undefined> => map.get(key) as T | undefined,
    set: async (key: string, value: unknown): Promise<void> => {
      s.calls++;
      if (s.calls === throwOnCall) throw new Error("simulated write failure");
      map.set(key, value);
    },
  };
  return s;
}

/** Narrow a `LoadResult` to the loaded case, failing loudly on any other status. */
function mustLoad(r: LoadResult): Loaded {
  if (r.status !== "loaded") throw new Error(`expected a loaded save, got "${r.status}"`);
  return r;
}

describe("persistence — rotating slots", () => {
  it("first save writes slot A and flips meta to 'a'", async () => {
    const store = memStore();
    const w = createWorld(1, makeConfig({}));
    const meta = await autosave(store, w, null, 1000);
    expect(meta.newest).toBe("a");
    expect(meta.lastSavedRealTime).toBe(1000);
    expect(meta.savedTick).toBe(w.tick);
    expect(store.map.get(SLOT_A)).toBeDefined();
    expect(store.map.get(SLOT_B)).toBeUndefined();
    expect(w.lastSavedRealTime).toBe(1000); // stamped in the worker, not sim/
  });

  it("second save writes the OLDER slot (B) and flips to 'b'", async () => {
    const store = memStore();
    const w = createWorld(1, makeConfig({}));
    const m1 = await autosave(store, w, null, 1000); // → A
    for (let i = 0; i < 10; i++) tick(w);
    const m2 = await autosave(store, w, m1, 2000); // → B (older)
    expect(m2.newest).toBe("b");
    expect(store.map.get(SLOT_B)).toBeDefined();
    // A is untouched from the first save (both slots now hold a world).
    expect(store.map.get(SLOT_A)).toBeDefined();
  });

  it("loadNewest returns the newest slot's world", async () => {
    const store = memStore();
    const w = createWorld(3, makeConfig({}));
    for (let i = 0; i < 25; i++) tick(w);
    await autosave(store, w, null, 5000);
    const loaded = mustLoad(await loadNewest(store));
    expect(loaded.lastSavedRealTime).toBe(5000);
    expect(loaded.world.tick).toBe(w.tick);
    expect(loaded.world.creatures.length).toBe(w.creatures.length);
    expect(loaded.meta.newest).toBe("a");
  });

  it("after loading from fallback, the next save rotates to the OTHER slot", async () => {
    const store = memStore();
    const w = createWorld(3, makeConfig({}));
    const m1 = await autosave(store, w, null, 1000); // A valid, meta → a
    for (let i = 0; i < 5; i++) tick(w);
    await autosave(store, w, m1, 2000); // B valid, meta → b
    // Corrupt newest (B) → load falls back to A; reported meta.newest must be 'a' so
    // the next save writes B (older), not A (the slot we just loaded).
    store.map.set(SLOT_B, { garbage: true } as unknown as SaveBlob);
    const loaded = mustLoad(await loadNewest(store));
    expect(loaded.meta.newest).toBe("a");
    const next = await autosave(store, loaded.world, loaded.meta, 3000);
    expect(next.newest).toBe("b"); // rotated away from the loaded slot
  });

  it("cold start: no meta → 'absent' (nothing saved, so writing is safe)", async () => {
    const store = memStore();
    expect((await loadNewest(store)).status).toBe("absent");
  });
});

describe("persistence — crash safety (write-older-then-flip)", () => {
  it("a crash between slot write and meta flip still loads the PRIOR slot", async () => {
    const store = memStore();
    const w = createWorld(7, makeConfig({}));
    // First save succeeds fully → slot A + meta{newest:a}.
    const m1 = await autosave(store, w, null, 1000);

    // Second save: write slot B succeeds, but the meta flip "crashes". Simulate by
    // manually writing the older slot then NOT flipping meta.
    for (let i = 0; i < 10; i++) tick(w);
    // Mimic autosave's internals up to — but NOT including — the meta flip: the older
    // slot (B) gets a valid world, but meta is never flipped (the "crash").
    store.map.set(SLOT_B, serialize(w));
    // meta still points at A (the flip never happened).
    const metaNow = store.map.get(META_KEY) as Meta;
    expect(metaNow.newest).toBe("a");

    // loadNewest must return the still-valid slot A (the pre-crash world).
    const loaded = mustLoad(await loadNewest(store));
    expect(loaded.lastSavedRealTime).toBe(m1.lastSavedRealTime);
  });

  it("newest slot corrupt → falls back to the other slot", async () => {
    const store = memStore();
    const w = createWorld(9, makeConfig({}));
    const m1 = await autosave(store, w, null, 1000); // A valid
    for (let i = 0; i < 5; i++) tick(w);
    await autosave(store, w, m1, 2000); // B valid, meta → b

    // Corrupt the newest slot (B).
    store.map.set(SLOT_B, { garbage: true } as unknown as SaveBlob);
    const loaded = mustLoad(await loadNewest(store));
    // Falls back to A (older but valid), and catch-up must count time from A's save.
    expect(loaded.world.creatures.length).toBeGreaterThan(0);
    expect(loaded.lastSavedRealTime).toBe(1000);
  });

  it("both slots corrupt → 'absent' (the bytes really are unusable), never throws", async () => {
    const store = memStore();
    const w = createWorld(2, makeConfig({}));
    await autosave(store, w, null, 1000);
    store.map.set(SLOT_A, { junk: 1 } as unknown as SaveBlob);
    store.map.set(SLOT_B, undefined);
    const loaded = await loadNewest(store);
    expect(loaded.status).toBe("absent");
  });

  // A slot READ can reject, not merely resolve undefined (IndexedDB read error under disk
  // pressure, an aborted transaction, a structured-clone failure on a large slot). That
  // must fall through to the fallback slot rather than escape the loop — otherwise a
  // transiently unreadable newest slot cold-starts the user over a world that was still
  // recoverable, and the next two autosaves overwrite both copies.
  it("newest slot READ rejects → still falls back to the other slot", async () => {
    const store = memStore();
    const w = createWorld(9, makeConfig({}));
    const m1 = await autosave(store, w, null, 1000); // A valid
    for (let i = 0; i < 5; i++) tick(w);
    await autosave(store, w, m1, 2000); // B valid, meta → b

    const base = store.get.bind(store);
    const failing: KeyValStore = {
      get: <T>(key: string): Promise<T | undefined> =>
        key === SLOT_B ? Promise.reject(new Error("IDB read failed")) : base<T>(key),
      set: store.set,
    };
    const loaded = mustLoad(await loadNewest(failing));
    expect(loaded.world.creatures.length).toBeGreaterThan(0);
  });

  // "Could not read" must NOT be reported as "nothing saved". The caller acts on that
  // difference: on an absent store `boot` starts founders and seeds an Autosaver with no
  // meta, whose rotation writes slot a and then slot b — so answering "absent" here means
  // a transient IndexedDB failure permanently overwrites an intact evolved world inside
  // about a minute. Both slots may be perfectly good; we simply could not see them.
  it("every read rejecting → 'unreadable', not 'absent' (never throws)", async () => {
    const failing: KeyValStore = {
      get: <T>(): Promise<T | undefined> => Promise.reject(new Error("IDB unavailable")),
      set: async (): Promise<void> => undefined,
    };
    await expect(loadNewest(failing)).resolves.toEqual({ status: "unreadable" });
  });

  it("the META read rejecting → 'unreadable', even though the slots are intact", async () => {
    const store = memStore();
    const w = createWorld(4, makeConfig({}));
    await autosave(store, w, null, 1000); // slot A holds a real world

    // Only the pointer read fails; the slot bytes are untouched and still loadable.
    const base = store.get.bind(store);
    const failing: KeyValStore = {
      get: <T>(key: string): Promise<T | undefined> =>
        key === META_KEY ? Promise.reject(new Error("IDB read failed")) : base<T>(key),
      set: store.set,
    };
    expect((await loadNewest(failing)).status).toBe("unreadable");
    // And the world really was recoverable — proving "absent" would have been a lie.
    expect(mustLoad(await loadNewest(store)).world.creatures.length).toBeGreaterThan(0);
  });
});

describe("Autosaver — in-flight guard + non-throwing", () => {
  it("caches meta across saves and rotates slots", async () => {
    const store = memStore();
    const w = createWorld(4, makeConfig({}));
    const saver = new Autosaver(store, null);
    expect(await saver.save(w, 1000)).toBe("saved");
    expect(saver.currentMeta()?.newest).toBe("a");
    for (let i = 0; i < 3; i++) tick(w);
    expect(await saver.save(w, 2000)).toBe("saved");
    expect(saver.currentMeta()?.newest).toBe("b");
  });

  it("returns 'failed' (never throws) + records lastError when the store write fails", async () => {
    const store = crashingStore(1); // first set() throws
    const w = createWorld(4, makeConfig({}));
    const saver = new Autosaver(store, null);
    expect(await saver.save(w, 1000)).toBe("failed");
    expect(saver.lastError).not.toBeNull();
  });

  it("a save arriving mid-flight is COALESCED into one trailing re-save (not dropped)", async () => {
    // A store whose writes we can hold open, so a second save() lands while the first is
    // in flight. The mid-flight call must return "skipped" but then trigger exactly one
    // trailing re-save with the LATEST world once the first settles.
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let firstWriteSeen = false;
    const writes: number[] = [];
    const map = new Map<string, unknown>();
    const store: KeyValStore = {
      get: async <T>(key: string): Promise<T | undefined> => map.get(key) as T | undefined,
      set: async (key: string, value: unknown): Promise<void> => {
        writes.push(1);
        // Hold only the FIRST slot write open so the second save() overlaps it.
        if (!firstWriteSeen && key !== META_KEY) {
          firstWriteSeen = true;
          await gate;
        }
        map.set(key, value);
      },
    };
    const w = createWorld(4, makeConfig({}));
    const saver = new Autosaver(store, null);

    const first = saver.save(w, 1000); // begins, blocks on the held slot write
    await Promise.resolve(); // let the first save reach the awaited write
    const second = await saver.save(w, 2000); // lands mid-flight → coalesced
    expect(second).toBe("skipped");

    (release as unknown as () => void)(); // let the first save finish
    expect(await first).toBe("saved");
    // The trailing re-save runs fire-and-forget in the finally; flush microtasks/awaits.
    await new Promise((r) => setTimeout(r, 0));
    // Two full saves' worth of writes happened (the coalesced one wasn't dropped).
    expect(writes.length).toBeGreaterThanOrEqual(4); // 2 slot writes + 2 meta flips
    expect(saver.currentMeta()?.newest).toBe("b"); // rotated twice: a → b
  });

  it("reports a failed trailing re-save to onTrailingResult instead of dropping it", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let slotWrites = 0;
    const store: KeyValStore = {
      get: async () => undefined,
      set: async (key: string): Promise<void> => {
        if (key === META_KEY) return;
        slotWrites++;
        if (slotWrites === 1) await gate;
        else throw new Error("quota exceeded");
      },
    };
    const w = createWorld(4, makeConfig({}));
    const saver = new Autosaver(store, null);
    const results: string[] = [];
    saver.onTrailingResult = (r) => results.push(r);

    const first = saver.save(w, 1000);
    await Promise.resolve();
    expect(await saver.save(w, 2000)).toBe("skipped");
    (release as unknown as () => void)();
    expect(await first).toBe("saved");
    await new Promise((r) => setTimeout(r, 0));
    expect(results).toEqual(["failed"]);
    expect(saver.lastError).toBe("quota exceeded");
  });

  it("a stopped autosaver performs no further writes (retired on world-swap)", async () => {
    const store = memStore();
    const w = createWorld(4, makeConfig({}));
    const saver = new Autosaver(store, null);
    expect(await saver.save(w, 1000)).toBe("saved");
    const writesBefore = store.map.size;
    saver.stop();
    expect(await saver.save(w, 2000)).toBe("skipped"); // retired → no write
    expect(store.map.size).toBe(writesBefore);
  });

  it("an autosaver stopped mid-write never flips meta over the new world's save", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let held = false;
    const map = new Map<string, unknown>();
    const store: KeyValStore = {
      get: async <T>(key: string): Promise<T | undefined> => map.get(key) as T | undefined,
      set: async (key: string, value: unknown): Promise<void> => {
        if (!held && key !== META_KEY) {
          held = true;
          map.set(key, value);
          await gate;
          return;
        }
        map.set(key, value);
      },
    };
    const oldSaver = new Autosaver(store, { newest: "a", lastSavedRealTime: 0, savedTick: 0 });
    const pending = oldSaver.save(createWorld(4, makeConfig({})), 1000); // writes slot B, held
    while (!held) await Promise.resolve();

    oldSaver.stop(); // world swap
    const fresh = new Autosaver(store, null);
    expect(await fresh.save(createWorld(5, makeConfig({})), 2000)).toBe("saved"); // A + meta a

    (release as unknown as () => void)();
    expect(await pending).toBe("skipped");
    expect((map.get(META_KEY) as Meta).newest).toBe("a");
  });
});

describe("Autosaver — two tabs on one save", () => {
  it("lets the tab that opened the world last keep the save, and stops the other", async () => {
    const store = memStore();
    const first = createWorld(4, makeConfig({}));
    const older = new Autosaver(store, null);
    expect(await older.save(first, 1000)).toBe("saved");

    const loaded = mustLoad(await loadNewest(store));
    for (let i = 0; i < 5; i++) tick(loaded.world);
    const newer = new Autosaver(store, loaded.meta);
    expect(await newer.save(loaded.world, 2000)).toBe("saved");

    expect(await older.save(first, 3000)).toBe("superseded");
    expect(await older.save(first, 4000)).toBe("skipped"); // and stays stopped
    expect(await newer.save(loaded.world, 5000)).toBe("saved");
    expect(mustLoad(await loadNewest(store)).world.tick).toBe(5);
  });

  it("claims the save even if the other tab saved while this one was loading", async () => {
    const store = memStore();
    const w = createWorld(4, makeConfig({}));
    const older = new Autosaver(store, null);
    await older.save(w, 1000);
    const loaded = mustLoad(await loadNewest(store));
    await older.save(w, 2000); // during the newer tab's catch-up

    const newer = new Autosaver(store, loaded.meta);
    expect(await newer.save(loaded.world, 3000)).toBe("saved");
    expect(newer.currentMeta()?.newest).toBe("a"); // rotated off the slot saved at 2000
    expect(await older.save(w, 4000)).toBe("superseded");
  });
});

describe("loadNewest — a save from a newer build", () => {
  it("is 'unreadable', never replaced, even when an older slot would load", async () => {
    const store = memStore();
    const w = createWorld(4, makeConfig({}));
    const m1 = await autosave(store, w, null, 1000);
    await autosave(store, w, m1, 2000);
    const newest = store.map.get(SLOT_B) as SaveBlob;
    store.map.set(SLOT_B, { ...newest, version: 9999 });
    expect(await loadNewest(store)).toEqual({ status: "unreadable" });
  });
});

describe("hasSavedWorld (landing 'Continue' gate)", () => {
  it("is false on an empty store and true once a world is saved", async () => {
    const store = memStore();
    expect(await hasSavedWorld(store)).toBe(false);
    await autosave(store, createWorld(9, makeConfig({})), null, 1000);
    expect(await hasSavedWorld(store)).toBe(true);
  });

  it("returns false (never throws) when the store read fails", async () => {
    const throwingStore: KeyValStore = {
      get: async () => {
        throw new Error("idb unavailable");
      },
      set: async () => {},
    };
    expect(await hasSavedWorld(throwingStore)).toBe(false);
  });
});

describe("savedWorldStatus (landing 'your world is from an older version' notice)", () => {
  it("is not stale when the save was written at the current world size", async () => {
    const store = memStore();
    const w = createWorld(9, makeConfig({}));
    await autosave(store, w, null, 1000);
    expect(await savedWorldStatus(store, w.config.worldWidth)).toEqual({
      exists: true,
      stale: false,
      saved: { tick: w.tick, at: 1000 },
    });
  });

  it("is stale when the save was written at a different world size", async () => {
    const store = memStore();
    // A world from before the 400×400 rebalance (docs/findings/world-scale-oscillation.md).
    const old = createWorld(9, makeConfig({ worldWidth: 1000, worldHeight: 1000 }));
    await autosave(store, old, null, 1000);
    expect(await savedWorldStatus(store, 400)).toMatchObject({ exists: true, stale: true });
  });

  /**
   * The signal that matters most in practice: every save written before `worldWidth`
   * existed in `meta` predates the rebalance that introduced it, so a missing value must
   * read as stale rather than as "fine".
   */
  it("treats a meta with no recorded width as stale", async () => {
    const store = memStore();
    await autosave(store, createWorld(9, makeConfig({})), null, 1000);
    const meta = (await store.get<Meta>(META_KEY)) as Meta;
    delete meta.worldWidth;
    await store.set(META_KEY, meta);
    expect(await savedWorldStatus(store, 400)).toMatchObject({ exists: true, stale: true });
  });

  it("drops a save moment it cannot trust", async () => {
    const store = memStore();
    await autosave(store, createWorld(9, makeConfig({})), null, 1000);
    const meta = (await store.get<Meta>(META_KEY)) as Meta;
    await store.set(META_KEY, { ...meta, lastSavedRealTime: Number.NaN });
    expect((await savedWorldStatus(store, 400)).saved).toBeNull();
  });

  it("reports no save on an empty store", async () => {
    expect(await savedWorldStatus(memStore(), 400)).toEqual({
      exists: false,
      stale: false,
      saved: null,
    });
  });

  /** "Absent" would license a fresh world whose autosaves overwrite slots that may be intact. */
  it("assumes a save exists (never throws) when the pointer read fails", async () => {
    const throwingStore: KeyValStore = {
      get: async () => {
        throw new Error("idb unavailable");
      },
      set: async () => {},
    };
    expect(await savedWorldStatus(throwingStore, 400)).toEqual({
      exists: true,
      stale: false,
      saved: null,
    });
  });
});
