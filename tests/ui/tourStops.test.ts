import type { CreatureFrame } from "@worker/protocol";
import { describe, expect, it } from "vitest";
import { nextStop, type TourStop, tourStops } from "../../src/ui/tourStops";

function creatures(rows: { id: number; size: number; speed: number; diet: number; age: number }[]) {
  const f = (pick: (r: (typeof rows)[number]) => number): Float32Array =>
    Float32Array.from(rows, pick);
  return {
    count: rows.length,
    ids: Int32Array.from(rows, (r) => r.id),
    lineage: Int32Array.from(rows, (r) => r.id * 10),
    size: f((r) => r.size),
    speed: f((r) => r.speed),
    diet: f((r) => r.diet),
    age: f((r) => r.age),
  } as unknown as CreatureFrame;
}

const world = creatures([
  { id: 1, size: 9, speed: 1, diet: 0.1, age: 50 },
  { id: 2, size: 2, speed: 8, diet: 0.9, age: 400 },
  { id: 3, size: 3, speed: 2, diet: 0.2, age: 5 },
]);

const stop = (id: number): TourStop => ({ id, lineage: id, why: "" });

describe("tourStops", () => {
  it("visits each notable creature, skipping one that has died since the last stats", () => {
    const stops = tourStops(world, {
      eldest: { id: 2, lineage: 20, value: 400 },
      prolific: { id: 99, lineage: 1, value: 4 },
      hunter: null,
    });
    expect(stops.map((s) => s.id)).toEqual([2, 1, 2, 2, 3]);
    expect(stops[0]?.lineage).toBe(20);
  });

  it("lists no meat-eater when nobody lives on meat, and nobody at all in an empty world", () => {
    const grazers = creatures([{ id: 1, size: 1, speed: 1, diet: 0.3, age: 1 }]);
    expect(tourStops(grazers, null).some((s) => s.why.includes("meat"))).toBe(false);
    expect(tourStops(creatures([]), null)).toEqual([]);
  });
});

describe("nextStop", () => {
  it("passes over the creature just watched and wraps around", () => {
    const stops = [stop(1), stop(1), stop(2)];
    expect(nextStop(stops, 1, 1)).toEqual({ stop: stops[2], turn: 3 });
    expect(nextStop(stops, 3, 2)).toEqual({ stop: stops[0], turn: 1 });
  });

  it("stays with the only creature left, and has nowhere to go without one", () => {
    expect(nextStop([stop(4)], 5, 4)?.stop.id).toBe(4);
    expect(nextStop([], 0, null)).toBeNull();
  });
});
