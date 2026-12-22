import { makeConfig } from "@sim/config";
import { totalEnergy } from "@sim/stats";
import { tick } from "@sim/tick";
import type { World } from "@sim/types";
import { createWorld } from "@sim/world";
import { describe, expect, it } from "vitest";

const COLS = 8;
const ROWS = 8;

/** A world with no plants or creatures, so soil only changes by diffusion. */
function bareWorld(spread: number): World {
  const config = makeConfig({ worldWidth: 200, worldHeight: 200, gridCols: COLS, gridRows: ROWS });
  config.tunables.FERTILITY_SPREAD = spread;
  const world = createWorld(1, config);
  world.creatures = [];
  world.creatureIds = [];
  world.plants = [];
  world.corpses = [];
  world.fields.fertility.fill(0);
  return world;
}

describe("fertility diffusion", () => {
  it("shares a hotspot equally with its four neighbours and conserves energy", () => {
    const world = bareWorld(0.2);
    const center = 3 * COLS + 3;
    world.fields.fertility[center] = 1000;
    const before = totalEnergy(world);

    tick(world);

    const f = world.fields.fertility;
    expect(f[center]).toBe(800);
    for (const n of [center - 1, center + 1, center - COLS, center + COLS]) expect(f[n]).toBe(50);
    expect(totalEnergy(world)).toBe(before);
  });

  it("keeps soil inside the grid at a corner instead of wrapping or losing it", () => {
    const world = bareWorld(1);
    world.fields.fertility[COLS - 1] = 1000;

    tick(world);

    const f = world.fields.fertility;
    expect(f[COLS - 1]).toBe(500);
    expect(f[COLS - 2]).toBe(250);
    expect(f[2 * COLS - 1]).toBe(250);
    expect(f[COLS]).toBe(0);
  });

  it("leaves the soil alone when the spread is zero", () => {
    const world = bareWorld(0);
    world.fields.fertility[10] = 1000;

    tick(world);

    expect(world.fields.fertility[10]).toBe(1000);
  });
});
