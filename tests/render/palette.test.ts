/**
 * palette.test.ts — the pure genome→appearance mapping (SPEC.md §Visual Design).
 * Node env: `appearance` is a pure function of the lean frame channels.
 */

import type { CreatureFrame } from "@worker/protocol";
import { describe, expect, it } from "vitest";
import { appearance } from "../../src/render/palette";

/** Build a one-creature CreatureFrame with the given expressed channel values. */
function frameOf(v: {
  hue?: number;
  size?: number;
  energyFrac?: number;
  diet?: number;
  armor?: number;
  toxicity?: number;
  age?: number;
  speed?: number;
}): CreatureFrame {
  return {
    count: 1,
    ids: Int32Array.of(1),
    x: Float32Array.of(0),
    y: Float32Array.of(0),
    heading: Float32Array.of(0),
    hue: Float32Array.of(v.hue ?? 200),
    size: Float32Array.of(v.size ?? 1),
    energyFrac: Float32Array.of(v.energyFrac ?? 1),
    diet: Float32Array.of(v.diet ?? 0),
    armor: Float32Array.of(v.armor ?? 0),
    toxicity: Float32Array.of(v.toxicity ?? 0),
    age: Float32Array.of(v.age ?? 0),
    speed: Float32Array.of(v.speed ?? 5),
    lineage: Int32Array.of(1),
  };
}

/** Extract the saturation percentage from an `hsl(h s% l%)` string. */
function satOf(hsl: string): number {
  const m = hsl.match(/hsl\(\s*[\d.]+\s+([\d.]+)%/);
  if (m === null) throw new Error(`not an hsl string: ${hsl}`);
  return Number(m[1]);
}

describe("appearance", () => {
  it("maps two hues to two distinguishable colors", () => {
    const a = appearance(frameOf({ hue: 10 }), 0);
    const b = appearance(frameOf({ hue: 210 }), 0);
    expect(a.fill).not.toBe(b.fill);
    expect(a.fill).toContain("hsl(10");
    expect(b.fill).toContain("hsl(210");
  });

  it("a starving creature is washed out (lower saturation) than a fed one", () => {
    const fed = appearance(frameOf({ energyFrac: 1 }), 0);
    const starving = appearance(frameOf({ energyFrac: 0 }), 0);
    expect(satOf(starving.fill)).toBeLessThan(satOf(fed.fill));
  });

  it("herbivores read plump/round, carnivores leaner", () => {
    const herb = appearance(frameOf({ diet: 0 }), 0);
    const carn = appearance(frameOf({ diet: 1 }), 0);
    expect(herb.roundness).toBeGreaterThan(carn.roundness);
    expect(carn.roundness).toBeGreaterThanOrEqual(0);
  });

  it("larger size → larger radius", () => {
    const small = appearance(frameOf({ size: 0.5 }), 0);
    const big = appearance(frameOf({ size: 9 }), 0);
    expect(big.radius).toBeGreaterThan(small.radius);
  });

  it("faster creatures grow more/longer legs", () => {
    const slow = appearance(frameOf({ speed: 0 }), 0);
    const fast = appearance(frameOf({ speed: 10 }), 0);
    expect(fast.legPairs).toBeGreaterThanOrEqual(slow.legPairs);
    expect(fast.legLength).toBeGreaterThan(slow.legLength);
    expect(Number.isInteger(fast.legPairs)).toBe(true);
    expect(slow.legPairs).toBeGreaterThanOrEqual(2);
  });

  it("armor grows dorsal plates; no armor → no plates", () => {
    const bare = appearance(frameOf({ armor: 0 }), 0);
    const armored = appearance(frameOf({ armor: 9 }), 0);
    expect(bare.plates).toBe(0);
    expect(armored.plates).toBeGreaterThan(0);
  });

  it("high toxicity flags the ornament ring", () => {
    expect(appearance(frameOf({ toxicity: 0 }), 0).toxic).toBe(false);
    expect(appearance(frameOf({ toxicity: 9 }), 0).toxic).toBe(true);
  });

  it("age strengthens the outline ring", () => {
    const young = appearance(frameOf({ age: 0 }), 0);
    const old = appearance(frameOf({ age: 5000 }), 0);
    expect(old.ageRing).toBeGreaterThan(young.ageRing);
  });

  it("hue wraps into 0..360", () => {
    const a = appearance(frameOf({ hue: 370 }), 0);
    expect(a.fill).toContain("hsl(10");
    const b = appearance(frameOf({ hue: -10 }), 0);
    expect(b.fill).toContain("hsl(350");
  });

  it("emits well-formed, NaN-free highlight and glow colors (rich render)", () => {
    const a = appearance(frameOf({ hue: 200, energyFrac: 1 }), 0);
    expect(a.highlight).toMatch(/^hsl\(200 \d+% \d+%\)$/);
    expect(a.glow).toMatch(/^hsla\(200 \d+% \d+% \/ [\d.]+\)$/);
    expect(a.highlight).not.toContain("NaN");
    expect(a.glow).not.toContain("NaN");
  });

  it("glow strengthens with energy (fed glows more than starving)", () => {
    const alphaOf = (g: string): number => {
      const m = g.match(/\/\s*([\d.]+)\)/);
      if (m === null) throw new Error(`no alpha in ${g}`);
      return Number(m[1]);
    };
    const fed = appearance(frameOf({ energyFrac: 1 }), 0);
    const starving = appearance(frameOf({ energyFrac: 0 }), 0);
    expect(alphaOf(fed.glow)).toBeGreaterThan(alphaOf(starving.glow));
  });
});
