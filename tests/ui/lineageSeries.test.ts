import { type LineageSample, lineageSeries } from "@store/lineageSeries";
import { describe, expect, it } from "vitest";

describe("lineageSeries", () => {
  it("keeps a plotted lineage's real count at samples where it was outside that sample's top few", () => {
    const samples: LineageSample[] = [
      { tick: 100, population: { 1: 50, 2: 40, 3: 5 } },
      // Lineage 3 is third here; with a limit of 2 a per-sample top-2 would drop it.
      { tick: 200, population: { 1: 60, 2: 4, 3: 30 } },
      { tick: 300, population: { 1: 10, 3: 3 } },
    ];
    const { points, plotted } = lineageSeries(samples, 2);
    expect(plotted).toEqual([1, 2]);
    expect(points.map((p) => p.l2)).toEqual([40, 4, 0]);
    expect(points.map((p) => p.l1)).toEqual([50, 60, 10]);
  });

  it("ranks by peak across the window, so a lineage that just died keeps its band", () => {
    const samples: LineageSample[] = [
      { tick: 100, population: { 7: 90, 8: 1 } },
      { tick: 200, population: { 8: 2, 9: 3 } },
    ];
    const { plotted, points } = lineageSeries(samples, 2);
    expect(plotted).toEqual([7, 9]);
    expect(points[1]?.l7).toBe(0);
  });

  it("breaks peak ties by the lower root so the band order is stable", () => {
    const { plotted } = lineageSeries([{ tick: 1, population: { 5: 3, 2: 3, 9: 3 } }], 3);
    expect(plotted).toEqual([2, 5, 9]);
  });

  it("returns no rows for no samples", () => {
    expect(lineageSeries([], 6)).toEqual({ points: [], plotted: [] });
  });
});
