/**
 * fmath.test.ts — cross-engine determinism.
 *
 * Same-engine determinism is guarded by determinism.test.ts. This file guards the
 * other half: the same seed must grow the same world on every machine, or a shared
 * link opens a stranger's world. Three layers:
 *   - the pinned transcendentals stay within about an ulp of the native ones,
 *   - no file under `src/sim/` calls an unpinned `Math` transcendental,
 *   - a golden fingerprint: CI runs on Linux, development on macOS, so a platform-
 *     dependent float sneaking back into `tick()` turns this red somewhere.
 */

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { makeConfig } from "@sim/config";
import * as fm from "@sim/fmath";
import { recordHistory } from "@sim/history";
import { serialize } from "@sim/serialize";
import { tick } from "@sim/tick";
import { createWorld } from "@sim/world";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

const ULP_SCALE = 4e-16;

describe("pinned transcendentals", () => {
  it("sin and cos match Math within an ulp over the sim's argument range", () => {
    fc.assert(
      fc.property(fc.double({ min: -40, max: 40, noNaN: true }), (x) => {
        expect(Math.abs(fm.sin(x) - Math.sin(x))).toBeLessThanOrEqual(ULP_SCALE);
        expect(Math.abs(fm.cos(x) - Math.cos(x))).toBeLessThanOrEqual(ULP_SCALE);
      }),
      { numRuns: 5000 },
    );
  });

  it("atan2 matches Math in every quadrant and on the axes", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        (y, x) => {
          const want = Math.atan2(y, x);
          expect(Math.abs(fm.atan2(y, x) - want)).toBeLessThanOrEqual(ULP_SCALE * Math.abs(want));
        },
      ),
      { numRuns: 5000 },
    );
    for (const [y, x] of [
      [0, 1],
      [0, -1],
      [-0, -1],
      [1, 0],
      [-1, 0],
      [0, 0],
    ] as const) {
      expect(fm.atan2(y, x)).toBe(Math.atan2(y, x));
    }
  });

  it("log matches Math across magnitudes, including the Box–Muller floor", () => {
    fc.assert(
      fc.property(fc.double({ min: Number.MIN_VALUE, max: 1e300, noNaN: true }), (v) => {
        const want = Math.log(v);
        expect(Math.abs(fm.log(v) - want)).toBeLessThanOrEqual(
          ULP_SCALE * Math.max(1, Math.abs(want)),
        );
      }),
      { numRuns: 5000 },
    );
    expect(fm.log(1)).toBe(0);
    expect(fm.log(0)).toBe(Number.NEGATIVE_INFINITY);
    expect(fm.log(-1)).toBeNaN();
    expect(fm.log(Number.MIN_VALUE)).toBeCloseTo(Math.log(Number.MIN_VALUE), 12);
  });

  it("hypot is the plain Euclidean norm", () => {
    expect(fm.hypot(3, 4)).toBe(5);
    expect(fm.hypot(-5, 12)).toBe(13);
  });
});

// `Math.sqrt`, `floor`, `round`, `abs`, `min`, `max`, `trunc`, `sign` are exact in
// IEEE-754 and fine to use. Everything here is implementation-defined in its last bit.
const UNPINNED =
  /\bMath\.(?:sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|exp|expm1|log|log1p|log2|log10|pow|hypot|cbrt)\s*\(/;

describe("sim/ uses only pinned transcendentals", () => {
  it("no source file under src/sim calls an unpinned Math function", async () => {
    const dir = new URL("../../src/sim/", import.meta.url);
    const offenders: string[] = [];
    for (const name of await readdir(dir)) {
      if (!name.endsWith(".ts")) continue;
      const lines = (await readFile(new URL(name, dir), "utf8")).split("\n");
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "");
        if (/^\s*\*/.test(code)) return;
        if (UNPINNED.test(code)) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("** is not used in src/sim either (it is Math.pow)", async () => {
    const dir = new URL("../../src/sim/", import.meta.url);
    const offenders: string[] = [];
    for (const name of await readdir(dir)) {
      if (!name.endsWith(".ts")) continue;
      const lines = (await readFile(new URL(name, dir), "utf8")).split("\n");
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "");
        if (/^\s*\*/.test(code) || code.includes("/**")) return;
        if (/[\w)\]]\s*\*\*\s*[\w(]/.test(code)) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});

/** sha1 of the whole save blob (wall-clock zeroed): every bit of world state. */
function stateHash(seed: number, ticks: number): string {
  const world = createWorld(seed, makeConfig({}));
  recordHistory(world);
  for (let i = 0; i < ticks; i++) {
    tick(world);
    recordHistory(world);
  }
  const blob = { ...serialize(world), lastSavedRealTime: 0 };
  const json = JSON.stringify(blob, (_k, v) =>
    ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v,
  );
  return createHash("sha1").update(json).digest("hex").slice(0, 16);
}

describe("cross-platform golden world", () => {
  // If an intentional sim change moves this, re-pin it — but only after checking the
  // new value on a second platform (e.g. `docker run node:22`), because a hash that
  // agrees only with itself proves nothing.
  it("seed 1 after 300 ticks has the pinned fingerprint on every platform", () => {
    expect(stateHash(1, 300)).toBe("0cc88700d786ed6e");
  });
});
