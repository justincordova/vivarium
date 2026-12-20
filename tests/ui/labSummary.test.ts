/**
 * labSummary.test.ts — the Laboratory's plain-language verdict and its first-guess
 * variant value (src/ui/labSummary.ts). Pure, Node env.
 */

import { suggestedValue, summarize } from "@ui/labSummary";
import { PARAMS } from "@ui/params";
import { describe, expect, it } from "vitest";
import type { LabVerdict } from "../../src/worker/lab";

function v(score: number, extinctAt: number | null = null): LabVerdict {
  return {
    score,
    extinctAt,
    health: {
      survivalTicks: extinctAt ?? 10_000,
      meanPopulation: 50,
      populationVariance: 100,
      traitVariance: 0.01,
      speciesCount: 4,
      maxDiameter: 0,
      extinctionEvents: extinctAt === null ? 0 : 1,
      behaviorNovelty: 0,
    },
  };
}

describe("summarize", () => {
  it("leads with a collapse on either branch", () => {
    expect(summarize("thirst rate", v(5), v(-30, 1_200))).toContain("died out 1,200 ticks");
    expect(summarize("thirst rate", v(-30, 800), v(5))).toContain("it survived");
    expect(summarize("thirst rate", v(-30, 800), v(-30, 900))).toContain("both branches");
  });

  it("calls a small score difference no difference", () => {
    expect(summarize("mutation rate", v(10), v(10.2))).toContain("little difference");
  });

  it("says which way the score moved", () => {
    expect(summarize("mutation rate", v(10), v(14))).toContain("more interesting");
    expect(summarize("mutation rate", v(10), v(6))).toContain("less interesting");
  });
});

describe("suggestedValue", () => {
  it("proposes a value that differs from the current one and stays in range", () => {
    for (const def of PARAMS) {
      for (const current of [def.min, def.def, def.max]) {
        const s = suggestedValue(def, current);
        expect(s).toBeGreaterThanOrEqual(def.min);
        expect(s).toBeLessThanOrEqual(def.max);
        expect(s).not.toBe(current);
      }
    }
  });
});

describe("PARAMS", () => {
  it("takes each default from the sim config, inside its slider range", () => {
    for (const def of PARAMS) {
      expect(def.def).toBeGreaterThanOrEqual(def.min);
      expect(def.def).toBeLessThanOrEqual(def.max);
    }
  });
});
