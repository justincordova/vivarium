import { makeConfig } from "@sim/config";
import { bodyDirection, edgeAngle, nearestWaterDir } from "@sim/tick";
import { Biome, type Creature } from "@sim/types";
import { createWorld } from "@sim/world";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

const config = makeConfig({ worldWidth: 200, worldHeight: 200 });
const template = createWorld(1, config).creatures[0] as Creature;
const RADIUS = 40;

function at(x: number, y: number, heading: number): Creature {
  return { ...template, x, y, heading };
}

describe("bodyDirection", () => {
  it("reads ahead, behind and to each side relative to the heading", () => {
    const facingUpY = at(100, 100, Math.PI / 2);
    expect(bodyDirection(facingUpY, 0, 5).ahead).toBeCloseTo(1);
    expect(bodyDirection(facingUpY, 0, -5).ahead).toBeCloseTo(-1);
    expect(bodyDirection(facingUpY, -5, 0).side).toBeCloseTo(1);
    expect(bodyDirection(facingUpY, 5, 0).side).toBeCloseTo(-1);
  });

  it("does not change when the creature and the target rotate together", () => {
    const angle = fc.double({ min: -3, max: 3, noNaN: true });
    fc.assert(
      fc.property(angle, angle, (offset, spin) => {
        const still = bodyDirection(at(0, 0, 0), Math.cos(offset), Math.sin(offset));
        const spun = bodyDirection(
          at(0, 0, spin),
          Math.cos(offset + spin),
          Math.sin(offset + spin),
        );
        expect(spun.ahead).toBeCloseTo(still.ahead, 9);
        expect(spun.side).toBeCloseTo(still.side, 9);
      }),
    );
  });

  it("is zero, not NaN, for something at the same spot", () => {
    expect(bodyDirection(at(5, 5, 1), 0, 0)).toEqual({ ahead: 0, side: 0 });
  });
});

describe("edgeAngle", () => {
  it("is silent away from every wall and grows toward one", () => {
    expect(edgeAngle(at(100, 100, 1), config, RADIUS)).toBe(0);
    const far = Math.abs(edgeAngle(at(30, 100, Math.PI / 2), config, RADIUS));
    const near = Math.abs(edgeAngle(at(5, 100, Math.PI / 2), config, RADIUS));
    expect(far).toBeGreaterThan(0);
    expect(near).toBeGreaterThan(far);
  });

  it("turning the way it points leads back into the world, from any wall or heading", () => {
    fc.assert(
      fc.property(
        fc.constantFrom([0, 100], [200, 100], [100, 0], [100, 200], [0, 0], [200, 200]),
        fc.double({ min: -3.1, max: 3.1, noNaN: true }),
        ([x, y], heading) => {
          const c = at(x as number, y as number, heading);
          const turned = heading + edgeAngle(c, config, RADIUS) * Math.PI;
          const inward = Math.atan2(100 - c.y, 100 - c.x);
          expect(Math.cos(turned - inward)).toBeCloseTo(1, 9);
        },
      ),
    );
  });

  it("is loudest when facing straight at the wall", () => {
    expect(Math.abs(edgeAngle(at(0, 100, Math.PI), config, RADIUS))).toBeCloseTo(1);
  });

  it("stays within -1..1 when the sense radius covers the whole world", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 200, noNaN: true }),
        fc.double({ min: 0, max: 200, noNaN: true }),
        fc.double({ min: -3.1, max: 3.1, noNaN: true }),
        (x, y, heading) => {
          expect(Math.abs(edgeAngle(at(x, y, heading), config, 500))).toBeLessThanOrEqual(1);
        },
      ),
    );
  });
});

describe("nearestWaterDir", () => {
  const world = createWorld(1, config);
  const { gridCols: cols, gridRows: rows } = config;
  const cw = 200 / cols;
  const ch = 200 / rows;

  it("points straight at a straight shore, not at its corner", () => {
    world.terrain.biome.fill(Biome.Grassland);
    const shore = Math.floor(rows / 2) + 3;
    for (let c = 0; c < cols; c++) world.terrain.biome[shore * cols + c] = Biome.Water;
    const col = Math.floor(cols / 2);
    const [dx, dy] = nearestWaterDir(world, (col + 0.5) * cw, (shore - 3 + 0.5) * ch);
    expect(dx).toBeCloseTo(0);
    expect(dy).toBeCloseTo(1);
  });

  it("agrees with checking every cell, whenever water is in range", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: -5, max: 5 }), fc.integer({ min: -5, max: 5 })), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.double({ min: 0, max: 0.999, noNaN: true }),
        fc.double({ min: 0, max: 0.999, noNaN: true }),
        (offsets, fx, fy) => {
          world.terrain.biome.fill(Biome.Grassland);
          const col = Math.floor(cols / 2);
          const row = Math.floor(rows / 2);
          const x = (col + fx) * cw;
          const y = (row + fy) * ch;
          let nearest = Number.POSITIVE_INFINITY;
          for (const [dc, dr] of offsets) {
            world.terrain.biome[(row + dr) * cols + col + dc] = Biome.Water;
            nearest = Math.min(
              nearest,
              Math.hypot((col + dc + 0.5) * cw - x, (row + dr + 0.5) * ch - y),
            );
          }
          const [dx, dy] = nearestWaterDir(world, x, y);
          const hit = offsets.some(
            ([dc, dr]) =>
              Math.hypot(
                (col + dc + 0.5) * cw - x - dx * nearest,
                (row + dr + 0.5) * ch - y - dy * nearest,
              ) < 1e-9,
          );
          expect(hit).toBe(true);
        },
      ),
    );
  });
});
