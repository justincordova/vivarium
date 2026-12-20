import { terrainPixel } from "@render/canvas";
import { describe, expect, it } from "vitest";

describe("terrainPixel", () => {
  it("paints dry cells in their plain biome colour", () => {
    expect(terrainPixel(1, 0.2)).toEqual([44, 70, 48, 255]);
    expect(terrainPixel(4, 0.55)).toEqual([56, 58, 64, 255]);
  });

  it("tints pooled water toward blue, more the wetter the cell", () => {
    const damp = terrainPixel(1, 0.7);
    const soaked = terrainPixel(1, 1);
    expect(damp[2]).toBeGreaterThan(48);
    expect(soaked[2]).toBeGreaterThan(damp[2]);
    expect(soaked[2]).toBeLessThanOrEqual(190);
  });

  it("falls back to grassland for an unknown biome and ignores non-finite water", () => {
    expect(terrainPixel(99, Number.NaN)).toEqual([44, 70, 48, 255]);
  });
});
