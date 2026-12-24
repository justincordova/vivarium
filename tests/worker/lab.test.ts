/**
 * lab.test.ts — Laboratory mode's controlled-experiment guarantees
 * (SPEC §Laboratory, phase-5-plan Task 5D.1): the control branch IS the live
 * world's future, the variant differs only by its one setting, both are reproducible
 * from the shared snapshot, and a branch that collapses is judged as a collapse.
 */

import { makeConfig } from "@sim/config";
import { recordHistory } from "@sim/history";
import { deserialize, serialize } from "@sim/serialize";
import { tick } from "@sim/tick";
import { createWorld } from "@sim/world";
import { describe, expect, it } from "vitest";
import { advanceLab, createLab, LAB_SAMPLE_INTERVAL, verdict } from "../../src/worker/lab";

function snapshot(seed = 4, ticks = 200) {
  const w = createWorld(
    seed,
    makeConfig({ worldWidth: 200, worldHeight: 200, gridCols: 64, gridRows: 64, founderCount: 30 }),
  );
  for (let i = 0; i < ticks; i++) {
    tick(w);
    recordHistory(w);
  }
  return serialize(w);
}

describe("createLab", () => {
  it("changes only the variant's one setting and marks it hand-edited", () => {
    const lab = createLab(snapshot(), { key: "MUT_GLOBAL", value: 2, horizon: 2_000 });
    expect(lab.control.world.config.tunables.MUT_GLOBAL).toBe(1);
    expect(lab.variant.world.config.tunables.MUT_GLOBAL).toBe(2);
    expect(lab.control.world.origin?.edited).toBe(false);
    expect(lab.variant.world.origin?.edited).toBe(true);
    expect(lab.forkTick).toBe(200);
  });

  it("clamps the variant's value into the setting's legal range", () => {
    const lab = createLab(snapshot(), { key: "HEAL_COST", value: -5, horizon: 2_000 });
    expect(lab.variant.world.config.tunables.HEAL_COST).toBe(0);
  });

  it("rejects an unknown setting and an unsupported horizon", () => {
    const blob = snapshot();
    expect(() => createLab(blob, { key: "toString", value: 1, horizon: 2_000 })).toThrow();
    expect(() => createLab(blob, { key: "MUT_GLOBAL", value: 1, horizon: 1e9 })).toThrow();
  });
});

describe("advanceLab", () => {
  it("runs the control branch bit-identically to the live world's own ticks", () => {
    const blob = snapshot();
    const lab = createLab(blob, { key: "MUT_GLOBAL", value: 4, horizon: 2_000 });
    advanceLab(lab, 300);

    const live = deserialize(blob);
    for (let i = 0; i < 300; i++) {
      tick(live);
      recordHistory(live);
    }
    expect(JSON.stringify(serialize(lab.control.world))).toBe(JSON.stringify(serialize(live)));
  });

  it("is reproducible from the shared snapshot, and the changed setting makes the branches diverge", () => {
    const blob = snapshot();
    const spec = { key: "MUT_GLOBAL", value: 8, horizon: 2_000 };
    const a = createLab(blob, spec);
    const b = createLab(blob, spec);
    advanceLab(a, 400);
    advanceLab(b, 400);
    expect(JSON.stringify(serialize(a.variant.world))).toBe(
      JSON.stringify(serialize(b.variant.world)),
    );
    expect(JSON.stringify(serialize(a.variant.world).creatures)).not.toBe(
      JSON.stringify(serialize(a.control.world).creatures),
    );
  });

  it("samples on the interval, counted from the fork, and stops at the horizon", () => {
    const lab = createLab(snapshot(), { key: "MUT_GLOBAL", value: 2, horizon: 2_000 });
    expect(advanceLab(lab, 1_999)).toBe(false);
    expect(advanceLab(lab, 50)).toBe(true);
    expect(lab.elapsed).toBe(2_000);
    expect(lab.control.world.tick).toBe(2_200);
    const ticks = lab.variant.samples.map((s) => s.tick);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBe(2_000);
    expect(ticks.every((t) => t % LAB_SAMPLE_INTERVAL === 0)).toBe(true);
  });

  // The live world rarely sits on a multiple of the history interval when forked, so
  // lab samples and history samples fall on different ticks — species must still read.
  it("charts species even when the fork is off the history sampling grid", () => {
    const lab = createLab(snapshot(4, 237), { key: "MUT_GLOBAL", value: 2, horizon: 2_000 });
    advanceLab(lab, 1_000);
    expect(lab.control.samples.slice(1).every((s) => s.species > 0)).toBe(true);
  });
});

describe("verdict", () => {
  it("judges a branch that collapses after the fork as a collapse", () => {
    const lab = createLab(snapshot(), { key: "HYDRATION_DECAY", value: 1, horizon: 2_000 });
    advanceLab(lab, 2_000);
    const control = verdict(lab.control, lab.elapsed);
    const variant = verdict(lab.variant, lab.elapsed);
    expect(variant.extinctAt).not.toBeNull();
    expect(variant.health.survivalTicks).toBe(variant.extinctAt);
    expect(variant.health.extinctionEvents).toBeGreaterThanOrEqual(1);
    expect(variant.score).toBeLessThan(0);
    expect(control.extinctAt).toBeNull();
    expect(control.health.survivalTicks).toBe(2_000);
  });
});

describe("a fork taken from a dead world", () => {
  it("is judged as extinct from the start, not as having survived", () => {
    const blob = snapshot();
    blob.creatures = [];
    const lab = createLab(blob, { key: "MUT_GLOBAL", value: 2, horizon: 2_000 });
    advanceLab(lab, 100);
    expect(verdict(lab.control, lab.elapsed)).toMatchObject({
      extinctAt: 0,
      health: { survivalTicks: 0 },
    });
  });
});
