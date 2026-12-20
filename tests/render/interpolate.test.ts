import { canBlend, FrameBlend, MAX_BLEND_TICKS } from "@render/interpolate";
import { makeConfig } from "@sim/config";
import { tick } from "@sim/tick";
import { createWorld } from "@sim/world";
import { buildRenderFrame } from "@worker/frame";
import type { RenderFrame } from "@worker/protocol";
import { describe, expect, it } from "vitest";

function framePair(): { prev: RenderFrame; next: RenderFrame } {
  const world = createWorld(5, makeConfig({ founderCount: 20 }));
  const prev = buildRenderFrame(world);
  for (let i = 0; i < 4; i++) tick(world);
  return { prev, next: buildRenderFrame(world) };
}

function indexOf(frame: RenderFrame, id: number): number {
  for (let i = 0; i < frame.creatures.count; i++) if (frame.creatures.ids[i] === id) return i;
  return -1;
}

describe("FrameBlend", () => {
  it("starts at the previous positions and ends on the newest frame itself", () => {
    const { prev, next } = framePair();
    const blend = new FrameBlend(prev, next);
    const start = blend.at(0);
    for (let i = 0; i < start.creatures.count; i++) {
      const j = indexOf(prev, start.creatures.ids[i] as number);
      if (j < 0) continue;
      expect(start.creatures.x[i]).toBe(prev.creatures.x[j]);
      expect(start.creatures.y[i]).toBe(prev.creatures.y[j]);
    }
    expect(blend.at(1)).toBe(next);
    expect(blend.at(3)).toBe(next);
  });

  it("moves each creature part of the way at a midpoint", () => {
    const { prev, next } = framePair();
    const mid = new FrameBlend(prev, next).at(0.5);
    for (let i = 0; i < mid.creatures.count; i++) {
      const j = indexOf(prev, mid.creatures.ids[i] as number);
      if (j < 0) continue;
      const expected = ((prev.creatures.x[j] as number) + (next.creatures.x[i] as number)) / 2;
      expect(mid.creatures.x[i]).toBeCloseTo(expected, 3);
    }
    // Everything but creature motion comes from the newest frame.
    expect(mid.tick).toBe(next.tick);
    expect(mid.plants).toBe(next.plants);
    expect(mid.creatures.hue).toBe(next.creatures.hue);
  });

  it("shows a creature that did not exist before at its new position", () => {
    const { prev, next } = framePair();
    const empty: RenderFrame = {
      ...prev,
      creatures: { ...prev.creatures, count: 0 },
    };
    const start = new FrameBlend(empty, next).at(0);
    expect(Array.from(start.creatures.x.subarray(0, next.creatures.count))).toEqual(
      Array.from(next.creatures.x.subarray(0, next.creatures.count)),
    );
  });

  it("turns the short way round across the ±π seam", () => {
    const { prev, next } = framePair();
    const id = next.creatures.ids[0] as number;
    const j = indexOf(prev, id);
    expect(j).toBeGreaterThanOrEqual(0);
    prev.creatures.heading[j] = Math.PI - 0.1;
    next.creatures.heading[0] = -Math.PI + 0.1;
    const h = new FrameBlend(prev, next).at(0.5).creatures.heading[0] as number;
    expect(Math.abs(Math.abs(h) - Math.PI)).toBeLessThan(1e-5);
  });
});

describe("canBlend", () => {
  it("blends consecutive frames but cuts on jumps, rewinds, and world swaps", () => {
    const { prev, next } = framePair();
    expect(canBlend(prev, next)).toBe(true);
    expect(canBlend(next, prev)).toBe(false);
    expect(canBlend(prev, prev)).toBe(false);
    expect(canBlend(prev, { ...next, tick: prev.tick + MAX_BLEND_TICKS + 1 })).toBe(false);
    expect(canBlend(prev, { ...next, worldWidth: next.worldWidth + 1 })).toBe(false);
  });
});
