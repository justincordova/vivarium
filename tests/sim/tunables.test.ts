/**
 * tunables.test.ts — every write path into `config.tunables` clamps through
 * `clampTunable`/`sanitizeTunables`, so these pin the legal ranges themselves.
 */

import { makeDefaultConfig } from "@sim/config";
import { tick } from "@sim/tick";
import { clampTunable, sanitizeTunables, tunableBounds } from "@sim/tunables";
import type { Tunables } from "@sim/types";
import { createWorld } from "@sim/world";
import { describe, expect, it } from "vitest";

const numericKeys = (): (keyof Tunables)[] => {
  const t = makeDefaultConfig().tunables as unknown as Record<string, unknown>;
  return Object.keys(t).filter((k) => typeof t[k] === "number") as (keyof Tunables)[];
};

describe("tunable bounds", () => {
  it("every default lies inside its own legal range", () => {
    const t = makeDefaultConfig().tunables as unknown as Record<string, number>;
    for (const key of numericKeys()) {
      const b = tunableBounds(key);
      expect(t[key], key).toBeGreaterThanOrEqual(b.min);
      expect(t[key], key).toBeLessThanOrEqual(b.max);
      if (b.integer) expect(Number.isInteger(t[key]), key).toBe(true);
    }
  });

  it("clampTunable rejects non-numbers and non-finite values", () => {
    expect(clampTunable("HEAL_COST", "3")).toBeNull();
    expect(clampTunable("HEAL_COST", Number.NaN)).toBeNull();
    expect(clampTunable("HEAL_COST", Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("clampTunable clamps and rounds integer keys", () => {
    expect(clampTunable("HEAL_COST", -1)).toBe(0);
    expect(clampTunable("WEIGHT_MUT_RATE", 4)).toBe(1);
    expect(clampTunable("CREATURE_CAP", 2.6)).toBe(3);
    expect(clampTunable("TICKS_PER_DAY", 0)).toBe(1);
    expect(clampTunable("EAT_THRESHOLD", -9)).toBe(-1);
    expect(clampTunable("MAX_TURN_RATE", 1e9)).toBe(Math.PI);
  });

  it("sanitizeTunables repairs a corrupted table in place", () => {
    const defaults = makeDefaultConfig().tunables;
    const t = makeDefaultConfig().tunables;
    const view = t as unknown as Record<string, unknown>;
    view.HEAL_COST = -3;
    view.TICKS_PER_DAY = Number.NaN;
    const out = sanitizeTunables(t);
    expect(out).toBe(t);
    expect(t.HEAL_COST).toBe(0);
    expect(t.TICKS_PER_DAY).toBe(defaults.TICKS_PER_DAY);
  });
});

describe("sensor referents", () => {
  it("the smallest legal referents and an empty temperature span keep brains finite", () => {
    const config = makeDefaultConfig();
    config.worldWidth = 200;
    config.worldHeight = 200;
    config.founderCount = 20;
    const t = config.tunables;
    for (const key of [
      "LIGHT_SENSOR_MAX",
      "SCENT_SENSOR_MAX",
      "WATER_CELL_MAX",
      "FERTILITY_CELL_MAX",
      "REPRO_CROWD_LIMIT",
    ] as const) {
      t[key] = clampTunable(key, 0) as number;
      expect(t[key], key).toBeGreaterThan(0);
    }
    t.TEMP_MIN = 20;
    t.TEMP_MAX = 20;
    const world = createWorld(5, config);
    for (let i = 0; i < 20; i++) tick(world);
    for (const c of world.creatures) {
      for (const h of c.hidden) expect(Number.isFinite(h)).toBe(true);
    }
  });
});
