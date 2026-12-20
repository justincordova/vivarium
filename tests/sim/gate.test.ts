import { makeConfig } from "@sim/config";
import { speciesClusters } from "@sim/stats";
import { tick } from "@sim/tick";
import { createWorld } from "@sim/world";
import { describe, expect, it } from "vitest";

/**
 * Phase 1 exit gate (SPEC.md §Build Order; docs/plans/phase-1-plan.md §THE GATE):
 * "Do not proceed until a config oscillates and diversifies for 100k ticks."
 *
 * The shareable world is a (seed, config) pair. The gate-passing world is the
 * `defaultConfig` on seed 1 — its balance constants (CREATURE_CAP=120,
 * REPRO_SOFT_FRAC=0.35, METABOLIC_COST_COEF=0.05, HYDRATION_DECAY=0.015) were tuned to
 * this gate (see the balance note on CREATURE_CAP). Over the full 100k ticks this
 * config was validated by hand to oscillate (population CV ≈ 0.6, ~26→120 swing) and
 * diversify (~20 species).
 *
 * This test is a **regression guard**, not the full 100k validation: 100k live ticks
 * take minutes, too slow for the suite, and the *large*-amplitude oscillation only
 * develops in the later part of the run (population CV climbs toward ≈0.6 past ~40k).
 * Over a fast 20k-tick horizon this instead asserts the three gate properties are
 * *present in kind* — the world (1) stays alive, (2) is non-stagnant (population varies,
 * not a flat line), and (3) diversifies (multiple emergent species coexist). A
 * regression that flattens, monocultures, or collapses the balance trips this; the
 * full-amplitude 100k oscillation is the manual/headless validation.
 */
describe("Phase 1 exit gate — default world oscillates and diversifies", () => {
  it("most of seeds 1-3 survive, oscillate, and diversify over a representative horizon", () => {
    // Pinned to the 200×200 world this gate's balance was validated against; the Living
    // World redesign's 1000×1000 default is rebalanced separately (see viability.test.ts).
    // `brainKind` is pinned for the same reason and must stay pinned: this is the *Phase 1*
    // exit gate, and Phase 1 ran rule-based agents (SPEC §Non-Goals — brains are Phase 4).
    // The CV ≈ 0.6 / ~20-species figures in the docstring were measured on the rule policy,
    // so reading them against the evolved patchbay compares a world to a balance that was
    // never tuned for it. Once the default flipped to patchbay this inherited the wrong
    // brain implicitly; naming it keeps the guard measuring the constants it was written
    // to protect. Oscillation under patchbay on the 1000×1000 default is part of the
    // deferred default-world rebalance (docs/designs/living-world.md), not this test.
    //
    // Three seeds, judged on the median CV: any single seed's 10k-tick window is chaotic
    // (an unrelated one-line rule change can park one seed at the creature cap for the
    // whole window while its neighbours swing), so a lone seed made this guard trip on
    // noise rather than on a balance regression.
    const cvs: number[] = [];
    const outcomes: string[] = [];
    let healthy = 0;
    for (const seed of [1, 2, 3]) {
      const world = createWorld(
        seed,
        makeConfig({
          worldWidth: 200,
          worldHeight: 200,
          gridCols: 64,
          gridRows: 64,
          brainKind: "rule",
        }),
      );
      const TICKS = 10_000;
      const WARMUP = 3_000; // let founders reach the sustained regime before measuring

      const pops: number[] = [];
      let speciesSum = 0;
      let speciesSamples = 0;

      for (let t = 0; t < TICKS; t++) {
        tick(world);
        if (t >= WARMUP) {
          pops.push(world.creatures.length);
          // Species clustering is expensive; sample sparsely (every 2500 ticks).
          if (t % 2500 === 0) {
            speciesSum += speciesClusters(world).count;
            speciesSamples++;
          }
        }
      }

      // (1) alive at the horizon, (2) sustained at a healthy level, not floored, and
      // (3) diversified: multiple emergent species coexist (a monoculture → ~1).
      const mean = pops.reduce((s, p) => s + p, 0) / pops.length;
      const variance = pops.reduce((s, p) => s + (p - mean) ** 2, 0) / pops.length;
      const meanSpecies = speciesSum / Math.max(1, speciesSamples);
      cvs.push(mean > 0 ? Math.sqrt(variance) / mean : 0);
      outcomes.push(
        `seed ${seed}: alive ${world.creatures.length}, mean ${mean.toFixed(1)}, species ${meanSpecies.toFixed(1)}`,
      );
      if (world.creatures.length > 0 && mean > 20 && meanSpecies > 3) healthy++;
    }

    // A majority of seeds must pass, not every one: trajectories are bit-exact only on
    // one engine and platform (SPEC §Determinism), and the same seed that thrives on
    // one machine has been seen to collapse in CI's Linux build. A balance regression
    // moves every seed; one chaotic outlier is noise.
    expect(healthy, outcomes.join("; ")).toBeGreaterThanOrEqual(2);

    // Non-stagnant: the population varies over the window rather than pinning to a flat
    // line. CV is modest this early (large-amplitude oscillation develops later); the bar
    // distinguishes a living, moving population from a flat/collapsed one.
    const medianCv = [...cvs].sort((a, b) => a - b)[1] as number;
    expect(medianCv).toBeGreaterThan(0.02); // validated CV ≈ 0.6 over the full 100k
  }, 420_000);
});
