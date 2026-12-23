/**
 * commands.test.ts — the Phase 3 god-power World mutators (Task 3.1).
 *
 * The load-bearing property: every god-power preserves the closed ledgers exactly
 * (`totalEnergy`/`totalWater` integer-equal before and after — AND after a real tick,
 * proving the mutation left the world in a valid state the sim can advance). Node env.
 */

import { makeConfig } from "@sim/config";
import { ARROWS } from "@sim/constants";
import { distance, expressTrait } from "@sim/genetics";
import { totalEnergy, totalWater } from "@sim/stats";
import { maxHealth, tick } from "@sim/tick";
import type { Creature } from "@sim/types";
import { createWorld } from "@sim/world";
import { describe, expect, it } from "vitest";
import {
  applyClone,
  applyDelete,
  applyEditGenome,
  applyPaint,
  applySetParam,
  applySpawn,
  cellIndexOf,
  deathCause,
  eldestOfLineage,
  familyOf,
} from "../../src/worker/commands";
import type { SpawnSpec } from "../../src/worker/protocol";

const spec = (over: Partial<SpawnSpec> = {}): SpawnSpec => ({
  x: 100,
  y: 100,
  traits: { size: 3, diet: 0.2, speed: 4 },
  hue: 200,
  energy: 250,
  hydration: 120,
  ...over,
});

describe("applySpawn", () => {
  it("adds a creature and conserves both ledgers (now and after a tick)", () => {
    const world = createWorld(1, makeConfig({}));
    const e0 = totalEnergy(world);
    const w0 = totalWater(world);
    const n0 = world.creatures.length;

    const id = applySpawn(world, spec());
    expect(id).toBeGreaterThanOrEqual(0);
    expect(world.creatures.length).toBe(n0 + 1);
    expect(world.creatureIds).toContain(id);
    expect(totalEnergy(world)).toBe(e0);
    expect(totalWater(world)).toBe(w0);

    tick(world);
    expect(totalEnergy(world)).toBe(e0);
    expect(totalWater(world)).toBe(w0);
  });

  it("draws endowment from the reservoir/water — never mints", () => {
    const world = createWorld(2, makeConfig({}));
    const res0 = world.solarReservoir;
    applySpawn(world, spec({ energy: 200, hydration: 0 }));
    expect(world.solarReservoir).toBe(res0 - 200);
  });

  it("expresses the spec traits on the spawned creature", () => {
    const world = createWorld(1, makeConfig({}));
    const id = applySpawn(world, spec({ traits: { size: 7, diet: 0.9 } }));
    const c = world.creatures.find((cr) => cr.id === id) as Creature;
    expect(expressTrait(c.genome.size)).toBeCloseTo(7, 5);
    expect(expressTrait(c.genome.diet)).toBeCloseTo(0.9, 5);
  });
});

describe("a spawned creature belongs to the world it lands in", () => {
  it("starts healthy and able to mate with the natives", () => {
    const world = createWorld(1, makeConfig({}));
    for (let i = 0; i < 300; i++) tick(world);
    const native = world.creatures[0] as Creature;
    const id = applySpawn(world, spec({ x: native.x, y: native.y }));
    const c = world.creatures.find((cr) => cr.id === id) as Creature;
    const t = world.config.tunables;
    expect(c.health).toBe(maxHealth(c, t));
    expect(distance(c.genome, native.genome, t)).toBeLessThan(t.SPECIES_COMPAT_THRESHOLD);
    // Its genes are its own: editing the spawn must not reach the native it was copied from.
    expect(c.genome.weightsA).not.toBe(native.genome.weightsA);
  });

  it("can still be placed in an empty world", () => {
    const world = createWorld(1, makeConfig({}));
    for (const id of [...world.creatureIds]) applyDelete(world, id);
    const e0 = totalEnergy(world);
    expect(applySpawn(world, spec())).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < 20; i++) tick(world);
    expect(totalEnergy(world)).toBe(e0);
  });
});

describe("applyClone", () => {
  it("places the same genes in the same bloodline, and conserves both ledgers", () => {
    const world = createWorld(1, makeConfig({}));
    const source = world.creatures[2] as Creature;
    const e0 = totalEnergy(world);
    const w0 = totalWater(world);
    const id = applyClone(world, source.id);
    const c = world.creatures.find((cr) => cr.id === id) as Creature;
    expect(c.genome).toEqual(source.genome);
    expect(c.genome.weightsA).not.toBe(source.genome.weightsA);
    expect(c.age).toBe(0);
    expect(world.lineageRoots[id]).toBe(world.lineageRoots[source.id] ?? source.id);
    tick(world);
    expect(totalEnergy(world)).toBe(e0);
    expect(totalWater(world)).toBe(w0);
  });

  it("gives a clone of a clone enough water to live, taken from around it", () => {
    const world = createWorld(1, makeConfig({}));
    const w0 = totalWater(world);
    let id = (world.creatures[2] as Creature).id;
    for (let i = 0; i < 4; i++) {
      const parent = world.creatures.find((cr) => cr.id === id) as Creature;
      id = applyClone(world, id);
      const c = world.creatures.find((cr) => cr.id === id) as Creature;
      expect(c.hydration).toBe(400);
      expect(c.x).not.toBe(parent.x);
    }
    expect(totalWater(world)).toBe(w0);
    tick(world);
    expect(world.creatureIds).toContain(id);
  });

  it("refuses, moving nothing, where there is no water to live on", () => {
    const world = createWorld(1, makeConfig({}));
    world.fields.water.fill(0);
    const n = world.creatures.length;
    const e0 = totalEnergy(world);
    const nextId = world.nextId;
    expect(applyClone(world, (world.creatures[2] as Creature).id)).toBe(-1);
    expect(world.creatures.length).toBe(n);
    expect(totalEnergy(world)).toBe(e0);
    expect(world.nextId).toBe(nextId);
  });

  it("does nothing when the original is gone", () => {
    const world = createWorld(1, makeConfig({}));
    const n = world.creatures.length;
    expect(applyClone(world, 999999)).toBe(-1);
    expect(world.creatures.length).toBe(n);
  });
});

describe("deathCause", () => {
  it("reads the final body and the reserves it was last seen with", () => {
    const c = createWorld(1, makeConfig({})).creatures[0] as Creature;
    const fed = { energy: 100, hydration: 100 };
    expect(deathCause({ ...c, health: 0 }, fed)).toBe("killed");
    expect(deathCause({ ...c, health: 50, age: 1e9 }, fed)).toBe("old age");
    expect(deathCause({ ...c, health: 50, age: 10 }, { energy: 1, hydration: 90 })).toBe("hunger");
    expect(deathCause({ ...c, health: 50, age: 10 }, { energy: 90, hydration: 1 })).toBe("thirst");
  });
});

describe("applyDelete", () => {
  it("removes a creature and conserves both ledgers (now and after a tick)", () => {
    const world = createWorld(1, makeConfig({}));
    const e0 = totalEnergy(world);
    const w0 = totalWater(world);
    const victim = world.creatures[3] as Creature;
    const n0 = world.creatures.length;

    expect(applyDelete(world, victim.id)).toBe(true);
    expect(world.creatures.length).toBe(n0 - 1);
    expect(world.creatureIds).not.toContain(victim.id);
    expect(totalEnergy(world)).toBe(e0);
    expect(totalWater(world)).toBe(w0);

    tick(world);
    expect(totalEnergy(world)).toBe(e0);
    expect(totalWater(world)).toBe(w0);
  });

  it("returns false for an unknown id", () => {
    const world = createWorld(1, makeConfig({}));
    expect(applyDelete(world, 999999)).toBe(false);
  });
});

describe("applyEditGenome", () => {
  it("edits a trait allele, clamped to the legal range", () => {
    const world = createWorld(1, makeConfig({}));
    const c = world.creatures[0] as Creature;
    applyEditGenome(world, c.id, { kind: "trait", gene: "size", allele: 0, value: 999 });
    expect(c.genome.size[0]).toBe(10); // clamped to size max
    applyEditGenome(world, c.id, { kind: "trait", gene: "size", allele: 1, value: 2 });
    expect(c.genome.size[1]).toBe(2);
  });

  it("edits hue with wraparound", () => {
    const world = createWorld(1, makeConfig({}));
    const c = world.creatures[0] as Creature;
    applyEditGenome(world, c.id, { kind: "trait", gene: "hue", allele: 0, value: 370 });
    expect(c.genome.hue[0]).toBeCloseTo(10, 5);
  });

  it("sets both homologs at once with allele 'both'", () => {
    const world = createWorld(1, makeConfig({}));
    const c = world.creatures[0] as Creature;
    expect(
      applyEditGenome(world, c.id, { kind: "trait", gene: "size", allele: "both", value: 3 }),
    ).toBe(true);
    expect(c.genome.size).toEqual([3, 3]);
    applyEditGenome(world, c.id, { kind: "trait", gene: "hue", allele: "both", value: 400 });
    expect(c.genome.hue[0]).toBeCloseTo(40, 5);
    expect(c.genome.hue[1]).toBeCloseTo(40, 5);
  });

  it("edits a brain arrow, invalidates derived cache, and zeros hidden", () => {
    const world = createWorld(1, makeConfig({}));
    const c = world.creatures[0] as Creature;
    c.derived = { weights: new Float32Array(ARROWS), enabled: new Uint8Array(ARROWS) };
    c.hidden.fill(0.5);
    applyEditGenome(world, c.id, {
      kind: "arrow",
      arrow: 5,
      homolog: "A",
      weight: 1.25,
      enabled: 1,
    });
    expect(c.genome.weightsA[5]).toBe(1.25);
    expect(c.genome.enabledA[5]).toBe(1);
    expect(c.derived).toBeUndefined();
    expect(Array.from(c.hidden).every((v) => v === 0)).toBe(true);
  });

  it("conserves ledgers (edits touch no quanta)", () => {
    const world = createWorld(1, makeConfig({}));
    const e0 = totalEnergy(world);
    const w0 = totalWater(world);
    const c = world.creatures[0] as Creature;
    applyEditGenome(world, c.id, { kind: "trait", gene: "aggression", allele: 0, value: 5 });
    expect(totalEnergy(world)).toBe(e0);
    expect(totalWater(world)).toBe(w0);
  });

  it("rejects a non-finite trait value instead of poisoning the genome", () => {
    const world = createWorld(1, makeConfig({}));
    const c = world.creatures[0] as Creature;
    const before = c.genome.size[0] as number;
    expect(
      applyEditGenome(world, c.id, {
        kind: "trait",
        gene: "size",
        allele: 0,
        value: Number.NaN,
      }),
    ).toBe(false);
    expect(c.genome.size[0]).toBe(before);
    expect(Number.isFinite(c.genome.size[0] as number)).toBe(true);
  });

  it("rejects a non-finite brain-arrow weight (would desync the forward pass)", () => {
    const world = createWorld(1, makeConfig({}));
    const c = world.creatures[0] as Creature;
    const before = c.genome.weightsA[5] as number;
    expect(
      applyEditGenome(world, c.id, {
        kind: "arrow",
        arrow: 5,
        homolog: "A",
        weight: Number.POSITIVE_INFINITY,
      }),
    ).toBe(false);
    expect(c.genome.weightsA[5]).toBe(before);
  });
});

describe("applyPaint", () => {
  it("fertility/light paint moves quanta to/from the reservoir (conserved)", () => {
    const world = createWorld(1, makeConfig({}));
    const e0 = totalEnergy(world);
    const cell = 100;
    applyPaint(world, "fertility", cell, +40, 0);
    expect(totalEnergy(world)).toBe(e0);
    applyPaint(world, "fertility", cell, -25, 0);
    expect(totalEnergy(world)).toBe(e0);
    tick(world);
    expect(totalEnergy(world)).toBe(e0);
  });

  it("water paint is a local redistribution — totalWater holds exactly (drought)", () => {
    const world = createWorld(1, makeConfig({}));
    const w0 = totalWater(world);
    const cell = cellIndexOf(world, 100, 100);
    const before = world.fields.water[cell] as number;
    applyPaint(world, "water", cell, -150, 1); // drought at the center
    expect(totalWater(world)).toBe(w0);
    expect(world.fields.water[cell] as number).toBeLessThan(before);
    tick(world);
    expect(totalWater(world)).toBe(w0);
  });

  it("water paint flood pulls from the ring into the center — totalWater holds", () => {
    const world = createWorld(1, makeConfig({}));
    const w0 = totalWater(world);
    const cell = cellIndexOf(world, 100, 100);
    const before = world.fields.water[cell] as number;
    applyPaint(world, "water", cell, +100, 1);
    expect(totalWater(world)).toBe(w0);
    expect(world.fields.water[cell] as number).toBeGreaterThan(before);
  });

  it("temperature paint sets the modulator directly (no ledger effect)", () => {
    const world = createWorld(1, makeConfig({}));
    const e0 = totalEnergy(world);
    const w0 = totalWater(world);
    const cell = cellIndexOf(world, 100, 100);
    applyPaint(world, "temperature", cell, +5, 0);
    expect(world.fields.temperature[cell] as number).toBeCloseTo(25, 5);
    expect(totalEnergy(world)).toBe(e0);
    expect(totalWater(world)).toBe(w0);
  });

  it("modulator paint quantizes a fractional delta (sim-read field stays integer)", () => {
    const world = createWorld(1, makeConfig({}));
    const cell = cellIndexOf(world, 100, 100);
    const before = world.fields.temperature[cell] as number;
    // A fractional delta must round (quantize-on-entry) — 2.6 → +3, not +2.6.
    applyPaint(world, "temperature", cell, 2.6, 0);
    expect(world.fields.temperature[cell] as number).toBeCloseTo(before + 3, 5);
  });

  // Terrarium debits influence only when the paint actually moved something, so a no-op
  // must be distinguishable from a real edit. Repeatedly droughting an already-dry cell is
  // the natural way to "make a desert" and must not burn the budget for nothing.
  describe("reports whether the world actually changed", () => {
    it("a real edit returns true", () => {
      const world = createWorld(1, makeConfig({}));
      const cell = cellIndexOf(world, 100, 100);
      expect(applyPaint(world, "water", cell, -150, 1)).toBe(true);
      expect(applyPaint(world, "fertility", cell, +40, 0)).toBe(true);
      expect(applyPaint(world, "temperature", cell, +5, 0)).toBe(true);
    });

    it("droughting an already-dry cell returns false", () => {
      const world = createWorld(1, makeConfig({}));
      const cell = cellIndexOf(world, 100, 100);
      // Drain the centre completely, then drought it again.
      while (applyPaint(world, "water", cell, -1000, 1)) {
        /* drain */
      }
      expect(world.fields.water[cell] as number).toBe(0);
      expect(applyPaint(world, "water", cell, -1000, 1)).toBe(false);
    });

    it("a zero delta and an out-of-range cell return false", () => {
      const world = createWorld(1, makeConfig({}));
      const cell = cellIndexOf(world, 100, 100);
      expect(applyPaint(world, "temperature", cell, 0, 0)).toBe(false);
      expect(applyPaint(world, "fertility", cell, 0, 0)).toBe(false);
      expect(applyPaint(world, "water", -1, -50, 1)).toBe(false);
      expect(applyPaint(world, "water", cell, Number.NaN, 1)).toBe(false);
    });

    it("a fractional or NaN cell is rejected and destroys no quanta", () => {
      const world = createWorld(1, makeConfig({}));
      const e0 = totalEnergy(world);
      const w0 = totalWater(world);
      const cell = cellIndexOf(world, 100, 100);
      for (const bad of [cell + 0.5, Number.NaN]) {
        expect(applyPaint(world, "fertility", bad, +40, 0)).toBe(false);
        expect(applyPaint(world, "water", bad, -40, 1)).toBe(false);
      }
      expect(totalEnergy(world)).toBe(e0);
      expect(totalWater(world)).toBe(w0);
    });
  });
});

describe("applySpawn input validation", () => {
  it("a NaN trait or hue falls back to a legal value instead of entering the genome", () => {
    const world = createWorld(1, makeConfig({}));
    const e0 = totalEnergy(world);
    const id = applySpawn(
      world,
      spec({ traits: { size: Number.NaN, speed: Number.POSITIVE_INFINITY }, hue: Number.NaN }),
    );
    const c = world.creatures.find((cr) => cr.id === id) as Creature;
    expect(Number.isFinite(c.genome.size[0])).toBe(true);
    expect(Number.isFinite(c.genome.speed[1])).toBe(true);
    expect(c.genome.hue).toEqual([0, 0]);
    for (let i = 0; i < 20; i++) tick(world);
    expect(totalEnergy(world)).toBe(e0);
  });

  it("sizes the spawned brain to the world's hidden count", () => {
    const world = createWorld(1, makeConfig({ hidden: 4 }));
    const id = applySpawn(world, spec());
    const c = world.creatures.find((cr) => cr.id === id) as Creature;
    const founder = world.creatures[0] as Creature;
    expect(c.genome.weightsA.length).toBe(founder.genome.weightsA.length);
  });
});

describe("applySetParam", () => {
  it("writes a tunable into world.config and changes sim behavior", () => {
    const world = createWorld(1, makeConfig({}));
    expect(applySetParam(world, "MUT_GLOBAL", 5)).toBe(true);
    expect(world.config.tunables.MUT_GLOBAL).toBe(5);
  });

  it("rejects unknown keys and non-finite values", () => {
    const world = createWorld(1, makeConfig({}));
    expect(applySetParam(world, "NOT_A_KEY", 1)).toBe(false);
    expect(applySetParam(world, "MUT_GLOBAL", Number.NaN)).toBe(false);
    expect(applySetParam(world, "toString", 1)).toBe(false);
  });

  it("clamps an out-of-range value into the tunable's legal range", () => {
    const world = createWorld(1, makeConfig({}));
    expect(applySetParam(world, "HEAL_COST", -5)).toBe(true);
    expect(world.config.tunables.HEAL_COST).toBe(0);
    expect(applySetParam(world, "TICKS_PER_DAY", 0)).toBe(true);
    expect(world.config.tunables.TICKS_PER_DAY).toBe(1);
    expect(applySetParam(world, "CREATURE_CAP", 80.6)).toBe(true);
    expect(world.config.tunables.CREATURE_CAP).toBe(81);
  });

  it("no legal value of any numeric tunable makes a tick throw or break a ledger", () => {
    const keys = Object.keys(makeConfig({}).tunables).filter(
      (k) => typeof (makeConfig({}).tunables as unknown as Record<string, unknown>)[k] === "number",
    );
    for (const extreme of [-1e9, 0, 1e9]) {
      const world = createWorld(3, makeConfig({ founderCount: 20 }));
      for (const k of keys) applySetParam(world, k, extreme);
      const e0 = totalEnergy(world);
      const w0 = totalWater(world);
      for (let i = 0; i < 5; i++) tick(world);
      expect(totalEnergy(world)).toBe(e0);
      expect(totalWater(world)).toBe(w0);
    }
  });

  it("the new value survives serialization (defines the trajectory)", async () => {
    const world = createWorld(1, makeConfig({}));
    applySetParam(world, "MUT_GLOBAL", 3.5);
    const { serialize } = await import("@sim/serialize");
    const blob = serialize(world);
    expect(blob.config.tunables.MUT_GLOBAL).toBe(3.5);
  });
});

describe("eldestOfLineage", () => {
  it("picks the oldest living member of the line, and null once the line is gone", () => {
    const world = createWorld(1, makeConfig({}));
    const [a, b, c] = world.creatures as [Creature, Creature, Creature];
    world.lineageRoots[a.id] = 7;
    world.lineageRoots[b.id] = 7;
    world.lineageRoots[c.id] = 8;
    a.age = 10;
    b.age = 50;
    c.age = 900;
    expect(eldestOfLineage(world, 7)).toBe(b.id);
    expect(eldestOfLineage(world, 8)).toBe(c.id);
    expect(eldestOfLineage(world, 12345)).toBeNull();
  });
});

describe("familyOf", () => {
  it("counts a creature's living children and its living bloodline", () => {
    const world = createWorld(1, makeConfig({}));
    const [a, b, c, d] = world.creatures as [Creature, Creature, Creature, Creature];
    for (const o of world.creatures) world.lineageRoots[o.id] = 99;
    world.lineageRoots[a.id] = 7;
    world.lineageRoots[b.id] = 7;
    world.lineageRoots[c.id] = 7;
    b.parentId = a.id;
    c.parentId = a.id;
    d.parentId = a.id; // a child that drifted into another lineage still counts as a child
    expect(familyOf(world, a)).toEqual({ lineage: 7, children: 3, kin: 3 });
    expect(familyOf(world, b)).toEqual({ lineage: 7, children: 0, kin: 3 });
  });
});
