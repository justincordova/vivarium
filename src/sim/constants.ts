/**
 * constants.ts — the balancing vocabulary.
 *
 * Every named constant the simulation references. Values marked `(tunable)` are
 * starting points to be swept in Phase 1, not law (SPEC.md §"Tick Semantics &
 * Units"). Values marked `(bench)` are chosen only after `vitest bench` reports
 * the real headless tick rate; the placeholders here are provisional.
 *
 * These are the *default* values. Every UI-mutable tunable is copied into
 * `Config` (see config.ts) and read by `tick()` from `world.config`, never by
 * importing this module directly — that indirection is load-bearing for
 * determinism, Phase 3 `setParam`, and Phase 5 forking. `constants.ts` supplies
 * the defaults `defaultConfig` copies in.
 *
 * This module is part of `sim/`: it imports nothing (SPEC.md §"The `sim/` purity
 * rule").
 */

// ─────────────────────────────────────────────────────────────────────────────
// Tick / time
// ─────────────────────────────────────────────────────────────────────────────

/** Ticks in a full day/night cycle. (tunable, sweepable) */
export const TICKS_PER_DAY = 1000;
/** Day/night cycles per season. (tunable) */
export const DAYS_PER_SEASON = 30;
/**
 * How fast world-time flows in real time, ms per tick. (bench, Phase 1 Task 1.4)
 *
 * Measured headless compute at steady-state (~100 creatures, rule policy) is
 * ~5.5 ms/tick (`tick.bench.ts`: ~183 Hz — up from ~4.4 ms after the hungry-wander
 * exploration fix, which moves dispersed foragers instead of freezing them). 50
 * ms/tick = 20 world-ticks/sec is a watchable display pace and leaves ample headroom
 * over the compute cost. This is a pacing knob (interval between ticks), not
 * compute-bound here; it is serialized so re-tuning post-Phase-4 is safe.
 */
export const MS_PER_TICK = 50;
/**
 * Offline catch-up ceiling, in ticks — chosen so worst-case catch-up < ~20s
 * (SPEC.md §Offline Catch-up). Catch-up is compute-bound: it calls `tick()` N times
 * as fast as possible.
 *
 * **Re-derived at Phase 4 Task 4.3b (grid 64×64).** Measured rates (`tick.bench.ts`
 * + direct timing, this machine):
 *   - rule steady-state at cap (~120 pop):        ~4.8–5.5 ms/tick  ← WORST CASE
 *   - patchbay steady-state (~50 pop):            ~3.9 ms/tick
 *   - evolved high-enable patchbay (mean(enabled)≈0.27, ~30 pop): ~1.2–4.2 ms/tick
 *
 * **Finding:** the 350-arrow forward pass is NOT the dominant cost — per-tick cost is
 * dominated by the per-creature spatial-hash sensing that BOTH brains pay, so it
 * scales with **population**, not enable density. Patchbay worlds run smaller
 * populations and tick no slower than the rule policy; enable density climbing to 0.27
 * did not make the worst case. The worst realistic tick is therefore still the
 * high-population rule/patchbay world near `CREATURE_CAP`, at ≤ ~5.5 ms/tick.
 *
 * Documented inequality (kept conservative — the measured worst is faster than the
 * bound, leaving headroom for slower machines):
 * `MAX_OFFLINE_TICKS × ms/tick = 3600 × 5.5 ms ≈ 19.8 s < 20 s`. The rate is
 * grid-resolution-specific (SPEC §Space & Fields — grid resolution is a
 * catch-up-speed knob); this derivation is for 64×64.
 *
 * **Re-measured with seasons ON (Phase 5C.1):** ~5.26 ms/tick at cap — the O(cells)
 * temperature-field write is negligible against per-creature sensing, so the seasonal
 * work did NOT move the worst case and the bound stays conservative. Serialized, so
 * re-deriving is safe. (bench, Phase 4 Task 4.3b + Phase 5C.1)
 *
 * ── RE-DERIVED for the Living World default (grid 128×128, world 1000×1000) ──
 *
 * The derivation above is for the **64×64** grid it names, and the rate is explicitly
 * grid-resolution-specific. Phase 6 enlarged the default world to 1000×1000 / 128×128
 * without re-deriving this constant, so the documented inequality has been describing a
 * world that no longer exists — the stated ~5.5 ms/tick was ~3× optimistic and offline
 * catch-up could run ~67 s against a <20 s promise.
 *
 * Re-measured on the current default (`pnpm bench`, same machine as the Phase 4 figures):
 *   - rule steady-state:                          ~13.3 ms/tick
 *   - patchbay steady-state:                      ~15.3 ms/tick
 *   - evolved high-enable patchbay (worst case):  ~18.6 ms/tick  ← WORST CASE
 *
 * The Phase 4 *finding* still holds and explains the jump: cost is dominated by
 * per-creature spatial-hash sensing and scales with **population**, not enable density.
 * The bigger world sustains a bigger population, so the per-tick cost rose with it.
 *
 * Re-derived bound at the measured worst case:
 * `MAX_OFFLINE_TICKS × ms/tick = 1000 × 18.6 ms ≈ 18.6 s < 20 s`.
 *
 * The practical cost is a shorter offline memory (~50 s of wall-clock at `MS_PER_TICK`
 * rather than ~3 min). That is the honest trade: a visitor who has been away longer
 * resumes from the cap instead of watching a minute-long freeze on reopen.
 *
 * ── RE-DERIVED for the rebalanced default (grid 128×128, world 400×400) ──
 *
 * `docs/findings/world-scale-oscillation.md` shrank the default world 1000→400 to restore
 * encounter density. Density is exactly what this constant is sensitive to: the Phase 4
 * finding above says cost is dominated by per-creature spatial-hash sensing, and sensing
 * cost scales with the number of neighbours *returned*, not just population. Same cap,
 * same grid, 6.25× the density → measurably slower ticks.
 *
 * Measured on the new default (seed 1, 4000-tick warmup, mean of 3000 timed ticks):
 *   - 1000×1000 (old default): ~20.8 ms/tick at pop 110
 *   - 400×400   (new default): ~34.0 ms/tick at pop 120  ← WORST CASE
 *
 * **`pnpm bench` under-reports this world and must not be used for this derivation
 * as-is.** Its `warmWorld` helper warms only 600 ticks, documented as reaching "~100
 * creatures" — adequate for the sparse 1000×1000 world (bench 18.6 vs 20.8 measured) but
 * not here, where it reports ~17 ms/tick against a measured 34. Plant density and the
 * neighbour counts that dominate the hot path have not saturated at 600 ticks in a world
 * this dense, so the bench measures a transient, not steady state.
 *
 * Re-derived bound at the measured worst case:
 * `MAX_OFFLINE_TICKS × ms/tick = 550 × 34.0 ms ≈ 18.7 s < 20 s`.
 *
 * Live pacing is unaffected: 34 ms fits inside the `MS_PER_TICK = 50` budget (68%
 * utilization), so the world still runs real-time at 1×. The cost is fast-forward
 * headroom, which falls from ~2.4× to ~1.5× real-time before the tick loop is the
 * bottleneck, and a shorter offline memory (~28 s of wall-clock).
 *
 * ── RE-DERIVED after the hot-path work (same default world, same method) ──
 *
 * Indexed food lookups, bounded spatial scans and cached expressed genomes cut the tick
 * ~4× without changing a single trajectory (bit-identical fingerprints). Re-measured
 * (4000-tick warmup, mean of 3000 timed ticks) over four seeds:
 *   - seed 1: ~6.2 ms/tick at pop 119, 23.7k plants  ← WORST CASE
 *   - seeds 2 / 7: ~3.8 / ~4.4 ms/tick at pop ~110;  seed 3: ~1.7 ms/tick at pop 39
 *
 * Re-derived bound at the measured worst case:
 * `MAX_OFFLINE_TICKS × ms/tick = 3000 × 6.2 ms ≈ 18.6 s < 20 s`.
 *
 * Offline memory grows back from ~28 s to ~2.5 min of wall-clock. Saves made under an
 * older default are moved to this one on load (`reconcileTunables`).
 *
 * ── RE-DERIVED after soil diffusion (same world; slowest 1000-tick window to tick 7000) ──
 *
 * `FERTILITY_SPREAD` keeps more plants alive, so worlds fill up sooner and each tick
 * costs more: seed 7 ~12.1 ms/tick at pop 118, 32.8k plants ← WORST CASE; seeds 5 / 6 /
 * 8: ~8.7 / ~10.1 / ~9.4.
 *
 * `MAX_OFFLINE_TICKS × ms/tick = 1600 × 12.1 ms ≈ 19.4 s < 20 s` (~80 s of offline
 * memory).
 */
export const MAX_OFFLINE_TICKS = 1600;

// ─────────────────────────────────────────────────────────────────────────────
// Movement / kinematics  (SPEC.md §Actions — the mass/accel formula)
// ─────────────────────────────────────────────────────────────────────────────

/** Max angular velocity per tick, radians, before the `metabolism` multiplier. (tunable) */
export const MAX_TURN_RATE = 0.35;
/** Max forward acceleration per tick, world-units, before `metabolism`/mass. (tunable) */
export const MAX_ACCEL = 0.5;
/** mass = 1 + K_SIZE·size + K_ARMOR·armor. Size contribution to mass. (tunable) */
export const K_SIZE = 1.0;
/** mass = 1 + K_SIZE·size + K_ARMOR·armor. Armor contribution to mass. (tunable) */
export const K_ARMOR = 0.5;

// ─────────────────────────────────────────────────────────────────────────────
// Brain skeleton  (SPEC.md §"Brain Design — the patchbay")
// ─────────────────────────────────────────────────────────────────────────────

/** Sensor input count. Widening it is a breaking world-geometry change (Living World
 * Phase 6B added 3 terrain senses: 18 → 21; Phase 7A added 3 kin senses: 21 → 24;
 * each reshapes ARROWS and old brains). */
export const SENSORS = 24;
/** Hidden-neuron count. Free parameter with a memory cost; subject of the enlargement experiment. */
export const HIDDEN = 10;
/** Action output count (SPEC.md §Actions). Phase 7A added the `nest` action: 7 → 8. */
export const ACTIONS = 8;
/**
 * Total arrows per homolog. A plain literal (SPEC.md: "keep each value a plain
 * literal; do not compute"); the structural relation
 * `ARROWS === SENSORS*HIDDEN + HIDDEN*HIDDEN + HIDDEN*ACTIONS` (420 === 240+100+80)
 * is asserted by constants.test.ts, which guards this literal.
 */
export const ARROWS = 420;
/** Fraction of arrows enabled in a newborn — sparse start (SPEC.md §"Newborns are sparse"). (tunable) */
export const NEWBORN_ENABLE_FRAC = 0.15;
/**
 * Phase 4 heritability gate (plan Task 4.3). Because brain *expression* is
 * mean-of-alleles but *inheritance* is meiotic per-arrow segregation, a child
 * inherits a resampled expressed brain — injecting per-generation phenotypic variance
 * from inheritance alone. The heritability metric is
 * `mean(parent↔child expressed-brain distance) / mean(population pairwise expressed-
 * brain distance)`. If that ratio exceeds this threshold — a child more than
 * ~half-as-far from its parents as two random creatures are from each other — behavior
 * cannot reliably accumulate under selection, and the deferred per-locus linkage
 * version-bump moves in-scope. This is a decision gate, not a live tick input (read
 * only by `scripts/compare.ts`). (analysis threshold) */
export const HERITABILITY_MAX = 0.5;

// ─────────────────────────────────────────────────────────────────────────────
// Activation function (pinned)  (SPEC.md §"Activation function (pinned)")
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pinned rational approximation of tanh — FROZEN. Changing these invalidates every
 * saved brain, so they are fixed now and never changed. `Math.tanh`/`sin`/`exp` are
 * not bit-identical across engines; this closed form keeps cross-engine determinism
 * reachable (SPEC.md §Determinism point 3).
 *
 * Form (a (2,2) Padé-style approximant, clamped outside ±TANH_APPROX_CLAMP):
 *   tanh(x) ≈ x·(TANH_APPROX_NUM_C + x²) / (TANH_APPROX_DEN_C0 + TANH_APPROX_DEN_C2·x²)
 * which for the pinned coefficients is  x·(27 + x²) / (27 + 9·x²).
 * Outside ±TANH_APPROX_CLAMP the result saturates to ±1.
 */
export const TANH_APPROX_NUM_C = 27;
export const TANH_APPROX_DEN_C0 = 27;
export const TANH_APPROX_DEN_C2 = 9;
/** |x| beyond this saturates to ±1 (the approximant overshoots past here). */
export const TANH_APPROX_CLAMP = 3;

// ─────────────────────────────────────────────────────────────────────────────
// Genetic distance  (SPEC.md §"Genetic distance")
// ─────────────────────────────────────────────────────────────────────────────

/** Weight on the Euclidean-over-expressed-weights term of genetic distance. (tunable) */
export const DIST_WEIGHT_COEF = 1.0;
/** Weight on the Hamming-over-expressed-masks term of genetic distance. (tunable) */
export const DIST_MASK_COEF = 0.5;

// ─────────────────────────────────────────────────────────────────────────────
// Mutation  (SPEC.md §Mutation — all rates draw from the `mutation` sub-stream)
// ─────────────────────────────────────────────────────────────────────────────

/** Per-homolog per-arrow probability of a Gaussian weight nudge. (tunable) */
export const WEIGHT_MUT_RATE = 0.02;
/** Std-dev of the weight nudge. (tunable) */
export const WEIGHT_MUT_SIGMA = 0.15;
/** Per-homolog per-arrow probability of flipping a 0→1 (brain grows). (tunable) */
export const ENABLE_ON_RATE = 0.002;
/** Per-homolog per-arrow probability of flipping a 1→0 (brain prunes). (tunable) */
export const ENABLE_OFF_RATE = 0.002;
/** Per-homolog per-disabled-arrow probability of neutral drift. (tunable) */
export const DRIFT_RATE = 0.01;
/** Std-dev of disabled-arrow neutral drift (SPEC.md pins this at 0.2). (tunable) */
export const DRIFT_SIGMA = 0.2;
/** Per-allele probability of a trait-gene mutation. (tunable) */
export const TRAIT_MUT_RATE = 0.03;
/**
 * Per-gene std-dev of a trait mutation, in the gene's own units. (tunable, per-gene)
 * Keyed by trait-gene name; every diploid trait gene in `Genome` has an entry.
 */
export const TRAIT_MUT_SIGMA = {
  size: 0.1,
  speed: 0.1,
  senseRadius: 0.1,
  metabolism: 0.1,
  aggression: 0.1,
  diet: 0.05,
  circadian: 0.05,
  nightVision: 0.1,
  armor: 0.1,
  toxicity: 0.1,
  offspringInvestment: 0.1,
  matingThreshold: 0.1,
  maxLifespan: 0.1,
  digestionEfficiency: 0.05,
  sociality: 0.05,
} as const;
/**
 * Per-gene std-dev of a *plant* trait mutation, in each gene's own units. (tunable,
 * per-gene) Separate from the creature `TRAIT_MUT_SIGMA` — plant genes have their own
 * ranges (e.g. `maxSize` 1–1000), so reusing a creature sigma would misfit them.
 */
export const PLANT_MUT_SIGMA = {
  maxSize: 5,
  height: 0.1,
  dispersal: 0.5,
  toughness: 0.02,
  seedInvestment: 2,
  maxAge: 50,
} as const;
/** Per-allele probability of a hue mutation. (tunable) */
export const HUE_MUT_RATE = 0.05;
/** Std-dev of hue drift, degrees, wrapped mod 360. (tunable) */
export const HUE_DRIFT = 5;
/**
 * The DoD "mutation rate" slider — a single global multiplier applied to every
 * per-locus rate above (never the sigmas). One knob, uniform pressure. (tunable)
 */
export const MUT_GLOBAL = 1.0;

// ─────────────────────────────────────────────────────────────────────────────
// Energy / water field dynamics  (SPEC.md §Energy, §Water, §Plant Lifecycle)
// ─────────────────────────────────────────────────────────────────────────────

/** Fraction of each light-field cell that decays back to `solarReservoir` per tick. (tunable) */
export const LIGHT_DECAY = 0.1;
/**
 * Fraction of a corpse's energy returned to local fertility per tick. Actual decay is
 * `max(1, floor(corpse.energy × CORPSE_DECAY_FRACTION))` so a corpse always reaches 0
 * in finite ticks (SPEC.md §Removal & Corpses). (tunable)
 */
export const CORPSE_DECAY_FRACTION = 0.05;
/**
 * Fraction of a creature's hydration store lost (returned to water field) per tick.
 * (tunable) 0.015 is a Phase-1-gate-tuned value (see the balance note on CREATURE_CAP). */
export const HYDRATION_DECAY = 0.015;
/** Per-tick photosynthesis rate cap, before headroom limiting (SPEC.md §Plant Lifecycle). (tunable) */
export const PLANT_GROWTH_MAX = 15;
/** Minimum light in a cell for a plant to photosynthesize. (tunable) */
export const LIGHT_THRESHOLD = 1;
/** Minimum fertility in a cell for a plant to photosynthesize. (tunable) */
export const FERTILITY_THRESHOLD = 1;
/**
 * Fraction of each cell's fertility shared equally among its four neighbours per tick.
 * Without it, energy from deaths stays locked in corpse hotspots and most plants stop
 * growing (docs/findings/late-game-floor.md). (tunable)
 */
export const FERTILITY_SPREAD = 0.05;
/** Soft plant carrying capacity: max plants per grid cell before seeding halts. (tunable) */
export const PLANT_CAP_PER_CELL = 2;

// ─────────────────────────────────────────────────────────────────────────────
// Health regeneration  (SPEC.md §"Health regeneration")
// ─────────────────────────────────────────────────────────────────────────────

/** Energy must exceed this for health to regenerate at all. (tunable) */
export const HEAL_ENERGY_THRESHOLD = 30;
/** Health points regenerated per tick when healing (capped at maxHealth). (tunable) */
export const HEAL_RATE = 1;
/** Energy paid per health point healed (credited to solarReservoir as heat). (tunable) */
export const HEAL_COST = 2;

// ─────────────────────────────────────────────────────────────────────────────
// Species / density  (SPEC.md §"What counts as mate", §Density-dependent removal)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Genetic-distance cutoff below which two creatures are compatible. One shared
 * constant for mate classification (sensor 9), the `mate` action gate, and
 * `speciesCount` clustering — they must never diverge into two. Mating alone waives it
 * below `ALLEE_POP_THRESHOLD`, where a shrinking population would otherwise run out of
 * compatible partners. (tunable)
 */
export const SPECIES_COMPAT_THRESHOLD = 8;
/** Fixed radius `localDensity(pos)` queries — sensor #11 and density removal share it. (tunable) */
export const DENSITY_RADIUS = 6;
/**
 * Hard population ceiling: an absolute cap that bounds memory/CPU. Reproduction is
 * fully suppressed at/above it — but it is NOT the primary brake. A hard cliff at the
 * food carrying capacity produces a fragile high-churn equilibrium that death-spirals
 * (diagnosed: births≈deaths at the cap, then a transient death excess cascades to
 * extinction). The graduated brake below is what actually stabilizes the population.
 *
 * **Phase-1-gate-tuned default.** `CREATURE_CAP=120`, `REPRO_SOFT_FRAC=0.35`,
 * `METABOLIC_COST_COEF=0.05`, `HYDRATION_DECAY=0.015` are the balance found for the
 * Phase 1 gate (a world that oscillates + diversifies for 100k ticks). Derived from an
 * energetic model — light (primary production) far exceeds consumption, so the collapse
 * was a spatial overshoot, not a resource shortage — plus probing. On seed 1 this
 * config oscillates (pop CV ≈ 0.6, ~26→120 swing) and diversifies (~20 species) for the
 * full 100k; all viability seeds survive. The winning config becomes the world Phase 2
 * renders (plan §Phase 1 exit). (tunable) */
export const CREATURE_CAP = 120;
/**
 * Graduated density-dependent reproduction brake (SPEC.md §World-Health: "density-
 * dependent effects" are the primary in-scope stabilizer). Below
 * `CREATURE_CAP × REPRO_SOFT_FRAC` reproduction is unrestricted; between the soft
 * threshold and the hard cap, a birth is stochastically suppressed with probability
 * rising to 1 at the cap (drawn from the deterministic `mating` stream). This smooth
 * negative feedback replaces the hard cliff, damping overshoot into a sustained
 * oscillation rather than a crash. 0.35 is the Phase-1-gate-tuned value: a gentle
 * throttle that keeps the population off the cap so it never overshoots into a spatial
 * crash (see the CREATURE_CAP balance note). (tunable) */
export const REPRO_SOFT_FRAC = 0.35;
/**
 * Local-crowding reproduction brake: a birth is additionally suppressed when the
 * parent's `localDensity` (within `DENSITY_RADIUS`) exceeds this many neighbors, so
 * dense demes stop breeding before sparse ones — creating refuges for losing
 * strategies (SPEC.md §World-Health: spatial heterogeneity → refuges → speciation).
 * (tunable) */
export const REPRO_CROWD_LIMIT = 8;
/**
 * Allee low-density starvation rescue threshold (SPEC.md §World-Health — density-
 * dependent effects). Energetic analysis showed primary production (light) vastly
 * exceeds consumption, so the collapse is a *spatial* overshoot: herbivores clump,
 * strip local plants, and mass-starve in a synchronized cascade. A gentle reproduction
 * throttle keeps the population near a healthy plateau, but a rare deep fluctuation can
 * still trigger the cascade. Below this population, a would-be *starvation* death on an
 * otherwise-viable creature is given a survival ration drawn from the reservoir (energy
 * conserved, not minted) — a floor that lets the rare deep dip recover instead of
 * terminating, so the plateau becomes a permanently-sustained (mildly oscillating)
 * population. Only starvation, only when already low, so normal dynamics are untouched.
 * (tunable) */
export const ALLEE_POP_THRESHOLD = 40;

// ─────────────────────────────────────────────────────────────────────────────
// Gated-action thresholds  (SPEC.md §Actions "Gated actions fire when their
// output exceeds a threshold")
// ─────────────────────────────────────────────────────────────────────────────

export const EAT_THRESHOLD = 0.5; // (tunable)
export const DRINK_THRESHOLD = 0.5; // (tunable)
export const ATTACK_THRESHOLD = 0.5; // (tunable)
export const MATE_THRESHOLD = 0.7; // (tunable) — must be quite full to seek a mate
export const EMIT_THRESHOLD = 0.5; // (tunable)
export const NEST_THRESHOLD = 0.6; // (tunable) — nest output must be fairly strong to build

// ─────────────────────────────────────────────────────────────────────────────
// Nests  (Society, Phase 7A — build/claim a home; emergent packs/territories)
// ─────────────────────────────────────────────────────────────────────────────

/** Max nest strength; reinforcement saturates here. High so a well-tended home persists
 * across long gaps between reinforcing visits — nests are durable places. (tunable) */
export const NEST_MAX_STRENGTH = 1200;
/** Strength lost per tick (a nest fades unless reinforced). Integer so `strength` stays a
 * whole number (serialized world state). (tunable) */
export const NEST_DECAY = 1;
/** Strength gained per successful nest action — a single visit buys a lasting home.
 * (tunable) */
export const NEST_REINFORCE = 120;
/** Energy cost of a nest action, paid creature→reservoir (building isn't free). (tunable) */
export const NEST_COST = 3;
/** Distance under which an existing same-lineage nest is reinforced (and within which its
 * shelter benefit applies) rather than a new nest created. (tunable) */
export const NEST_CLAIM_RADIUS = 20;
/** Metabolic-drain multiplier (<1) when sheltering on a same-lineage nest — a rate
 * modulator that mints nothing (only reduces an outbound transfer). (tunable) */
export const NEST_SHELTER_METAB_MULT = 0.6;
/** Hard ceiling on nest count (memory bound, like CREATURE_CAP). (tunable) */
export const NEST_CAP = 2000;

// ─────────────────────────────────────────────────────────────────────────────
// Rule-policy fractions  (consumed by RuleBasedBrain.think, Task 0.6.1)
// ─────────────────────────────────────────────────────────────────────────────

/** Energy fraction below which a creature seeks food. (tunable) */
export const HUNGRY_FRAC = 0.8;
/** Hydration fraction below which a creature seeks water. (tunable) */
export const THIRSTY_FRAC = 0.4;
/**
 * Energy fraction below which flee-from-threat is suppressed in favor of feeding.
 * "Not critical" in the policy means energy ≥ CRITICAL_FRAC. (tunable)
 */
export const CRITICAL_FRAC = 0.2;
/**
 * Hysteresis: ticks a creature stays committed to a chosen target before
 * re-selecting — prevents the steer-toward-nearest limit cycle. (tunable)
 */
export const TARGET_COMMIT_TICKS = 20;

// ─────────────────────────────────────────────────────────────────────────────
// Trait maxima / sensor normalizers  (SPEC.md §Sensors — every 0..1 sensor has a
// named referent)
// ─────────────────────────────────────────────────────────────────────────────

/** maxEnergy = MAX_ENERGY_BASE + MAX_ENERGY_PER_SIZE·size (SPEC.md: larger energy store). (tunable) */
export const MAX_ENERGY_BASE = 50;
export const MAX_ENERGY_PER_SIZE = 50;
/** maxHydration = MAX_HYDRATION_BASE + MAX_HYDRATION_PER_SIZE·size. (tunable, new modeling choice) */
export const MAX_HYDRATION_BASE = 50;
export const MAX_HYDRATION_PER_SIZE = 50;
/** maxHealth = MAX_HEALTH_BASE + MAX_HEALTH_PER_SIZE·size + MAX_HEALTH_PER_ARMOR·armor. (tunable) */
export const MAX_HEALTH_BASE = 20;
export const MAX_HEALTH_PER_SIZE = 40;
export const MAX_HEALTH_PER_ARMOR = 40;

/** Temperature sensor normalization range (sensor 13). (tunable) */
export const TEMP_MIN = -10;
export const TEMP_MAX = 40;
/**
 * Seasonal + day/night temperature model (Phase 5C.1; SPEC.md §Space & Fields "Day/night
 * is selection pressure"). Temperature is a **deterministic pure function of
 * `world.tick`** (no RNG/wall-clock) and is a non-conserved modulator field, so it never
 * touches the ledger. The seasonal cycle is a **triangle wave** (see `temperatureAt` in
 * tick.ts), NOT `Math.sin` — sin is not bit-identical across JS engines and would break
 * cross-engine determinism. Actual temperature at a tick:
 *   `TEMP_BASELINE + TEMP_SEASON_AMPLITUDE·triangle(seasonPhase) − (isNight ? TEMP_NIGHT_DROP : 0)`,
 * where `triangle` ramps linearly from −1→+1→−1 over the season.
 * (tunable) */
export const TEMP_BASELINE = 18;
export const TEMP_SEASON_AMPLITUDE = 14;
export const TEMP_NIGHT_DROP = 10;
/**
 * Cold-temperature metabolic surcharge (SPEC.md §"Temperature is a cost modulator"):
 * below `TEMP_COMFORT`, a creature pays extra metabolic energy proportional to the cold
 * deficit and INVERSELY to `size` (small bodies lose heat faster → cold taxes them more).
 * Surcharge = `TEMP_COLD_COEF · max(0, TEMP_COMFORT − localTemp) / size`, quantized, routed
 * to `solarReservoir` as heat (conserved). No new gene — the pressure is felt through the
 * existing `size` (and `circadian`, via the night drop). (tunable) */
export const TEMP_COMFORT = 10;
export const TEMP_COLD_COEF = 0.08;
/** Light sensor normalization ceiling (sensor 12). (tunable) */
export const LIGHT_SENSOR_MAX = 100;
/** Scent sensor normalization ceiling (sensor 16). (tunable) */
export const SCENT_SENSOR_MAX = 100;
/** Local-water sensor normalization ceiling (sensor 14). (tunable) */
export const WATER_CELL_MAX = 100;
/** Local-fertility sensor normalization ceiling (sensor 15). (tunable) */
export const FERTILITY_CELL_MAX = 100;

// ─────────────────────────────────────────────────────────────────────────────
// Contests  (SPEC.md §Contests)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Multiplier on the size·metabolism baseline metabolic drain per tick. (tunable)
 * 0.05 is the Phase-1-gate-tuned value (see the CREATURE_CAP balance note): a lower
 * drain gives foragers the runway to survive the gaps between meals in the spatially
 * clumped food landscape. */
export const METABOLIC_COST_COEF = 0.05;
/** Multiplier on the speed² movement-energy cost per tick. (tunable) */
export const MOVEMENT_COST_COEF = 0.01;

/**
 * A creature registers another as a *threat* only if the other's attack power
 * exceeds its own defensive scale by this factor — a margin so near-peers don't all
 * flee each other and starve the bootstrap. (tunable)
 */
export const THREAT_MARGIN = 1.5;

/** reach = REACH_BASE + REACH_PER_SIZE·size. Base interaction reach, world units. (tunable) */
export const REACH_BASE = 2.0;
/** reach = REACH_BASE + REACH_PER_SIZE·size. Size term. (tunable) */
export const REACH_PER_SIZE = 0.5;
/** Escape-check sigmoid coefficient on the speed differential. (tunable) */
export const K_SPEED = 2.0;
/** Escape-check sigmoid coefficient on off-heading. (tunable) */
export const K_ANGLE = 1.0;

/**
 * Damage per landed hit = `ATTACK_DAMAGE_COEF × attackPower`.
 *
 * `attackPower` (`aggression × size`) is a **unitless contest strength** — it is compared
 * against `defenseScale` as a ratio in `pWin = power/(power+resist)`. It was also being
 * used directly as damage in *health* units, and the two scales do not match, which is why
 * predation never happened (`docs/findings/carnivore-niche.md`):
 *
 *   founder herbivore maxHealth = 20 + 40·size(3) + 40·armor(≈5) = 340
 *   founder carnivore damage    =      aggression(4) · size(5)   =  20   → 17 landed hits
 *
 * 17 landed hits is ~30 attempts after escapes and lost contests, against 1 HP/tick
 * regeneration — so a kill was effectively unreachable, the carnivore paid the attack cost
 * for nothing, and selection deleted the niche within ~2000 ticks (measured: carnivore
 * fraction 0.167 → 0.025).
 *
 * 2.0 puts a founder kill at ~8 landed hits instead of 17 — enough that hunting can pay,
 * while a chase stays visible rather than an instant delete. Deliberately a separate
 * coefficient rather than a bigger `aggression` range: scaling `attackPower` itself would
 * also move `pWin` and `isThreat`, changing who *initiates* and who *flees*, not just how
 * hard a landed hit lands.
 *
 * **Why 2.0 and not 4.0, which measured better.** 4.0 yields ~3× the predation (43 kills
 * by tick 14k against 14 at 2.0, and 2 unfixed) and is closer to the right physics. It is
 * held back by `gate.test.ts`, whose `cv > 0.02` assertion it fails. That gate world is
 * pinned at its cap in *every* variant — mean 119 of a 120 cap — so its CV is noise around
 * a flat line, and the unfixed baseline passes by a hair:
 *
 *   coef 1.0 (unfixed): mean 118.7  cv 0.0279  min 95   kills 0   ← passes on 0.0079 margin
 *   coef 2.0:           mean 118.5  cv 0.0358  min 88   kills 2   ← improves the metric
 *   coef 4.0:           mean 119.3  cv 0.0131  min 110  kills 4   ← fails
 *
 * So the assertion is not measuring "oscillates vs flat"; it is measuring how much noise a
 * saturated population happens to have, and more predation regulates that noise away. That
 * gate needs replacing (`docs/findings/carnivore-niche.md`) — but rewriting a phase exit
 * criterion to admit one's own change is how Phase 6 rotted, so 2.0 ships: a real
 * improvement that also improves the gate's own metric, leaving 4.0 for a deliberate
 * decision about the gate. (tunable)
 */
export const ATTACK_DAMAGE_COEF = 2.0;

// ── Terrarium mode — the stewardship budget (SPEC §Terrarium) ──────
//
// Influence is what makes a god-power a *decision* rather than a debug button. It
// accrues per TICK, never per wall-clock second: wall-clock must not enter `sim/`, and a
// per-tick rule means offline catch-up refills the budget correctly for free instead of
// needing its own code path.

/** Maximum influence a steward can bank. Caps how much can be spent in one burst. */
export const INFLUENCE_MAX = 100;
/** Ticks per point of influence regained — the pacing knob (100 → full in ~2 min at 1×). */
export const INFLUENCE_REFILL_TICKS = 25;
/**
 * Costs, ordered by how much the power perturbs a world that is supposed to be evolving
 * on its own: injecting a genome nobody evolved is the strongest intervention, a
 * local water shock (drought/flood) is the middle tier, and removing one creature is the mildest.
 */
export const INFLUENCE_COST_SPAWN = 25;
export const INFLUENCE_COST_DELETE = 10;
export const INFLUENCE_COST_PAINT = 40;

// ─────────────────────────────────────────────────────────────────────────────
// Scent emission  (SPEC.md §Actions — emit scent, action 6)
// ─────────────────────────────────────────────────────────────────────────────

/** Intensity written into the scent field by a low-constant emit (rule policy). (tunable) */
export const EMIT_INTENSITY = 10;

/**
 * Normalized-distance (of senseRadius) below which a rendezvousing creature treats a
 * mate as "arrived" and holds, if the tick loop's real-units `mateInReach` is not
 * supplied. Fallback only. (tunable)
 */
export const RENDEZVOUS_ARRIVE_FRAC = 0.05;

// ─────────────────────────────────────────────────────────────────────────────
// Phase 1 — world-health metrics  (SPEC.md §World-Health Metrics; plan Task 1.1)
//
// These are read only by `stats.ts` (outside the `tick()` determinism boundary),
// never by `tick()`. They tune what the *metrics* measure, so several are swept in
// Task 1.5 (their value, not just their speed, changes the reported health).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `speciesCount` clustering restricts compatibility edges to creatures within this
 * spatial radius of each other (allopatric speciation is spatial). Changes the
 * metric's *value*, not just its speed: too small → every deme reads as its own
 * species; too large → global single-linkage chaining returns. Swept in Task 1.5
 * with its sensitivity checked. (tunable) */
export const SPECIES_SPATIAL_RADIUS = 25;

/**
 * How often (in ticks) `speciesCount`/species clustering is recomputed — the
 * ~500-tick cadence from SPEC.md §Lineage. The metric is expensive, so it is not
 * recomputed every tick. (tunable) */
export const SPECIES_RECOMPUTE_INTERVAL = 500;

/**
 * Trailing timescale (in ticks) of the per-creature action-fire accumulator backing
 * `behaviorNovelty`. Realized as an exponential-decay histogram with decay factor
 * `1 − 1/NOVELTY_WINDOW` (the standard bounded-memory realization of a trailing
 * window: O(8) per tick, O(8) to serialize, continuous across save/catch-up). (tunable) */
export const NOVELTY_WINDOW = 500;

/**
 * A continuous output (turn, accelerate) counts as a "fire" this tick when its
 * magnitude exceeds this threshold — gives the 2 continuous actions a well-defined
 * fire predicate alongside the 6 gated actions. (tunable) */
export const NOVELTY_ACT_EPS = 0.1;

/**
 * `behaviorNovelty` subsamples this many creatures (ascending id) and computes mean
 * pairwise Jensen–Shannon divergence over their action histograms — an O(constant)
 * cost independent of population. (tunable) */
export const NOVELTY_SAMPLE = 200;

/**
 * Recent-window size (in samples) kept at full detail before older history is
 * downsampled to 1 point / `HISTORY_DOWNSAMPLE_TICKS` (SPEC.md §Lineage). (tunable) */
export const HISTORY_RECENT_WINDOW = 200;

/** Older history is downsampled to one point per this many ticks (SPEC.md §Lineage). (tunable) */
export const HISTORY_DOWNSAMPLE_TICKS = 1000;

/**
 * Cap on the downsampled (older-than-recent) part of `world.history`. Once it would
 * exceed this, the bucket width doubles until it fits, so an ancient world keeps a
 * coarser but bounded record instead of one sample per 1000 ticks forever. (tunable) */
export const HISTORY_MAX_OLD_SAMPLES = 500;

/** How often (in ticks) a history sample is recorded into `world.history`. (tunable) */
export const HISTORY_SAMPLE_INTERVAL = 100;

// ─────────────────────────────────────────────────────────────────────────────
// Phase 5A.3 — typed lineage events (the "while you were away" report)
//
// Read only by `history.ts` on the sampling cadence (outside `tick()`), keyed on the
// stable founder-lineage-root id. Deterministic (functions of sampled per-root
// population), so they fire identically live or during offline catch-up.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A `lineageBoom` fires when a lineage's population ≥ `BOOM_FACTOR`× its value
 * `BOOM_WINDOW` ticks ago. `BOOM_WINDOW` is measured in ticks (compared against the
 * retained history samples). (tunable) */
export const BOOM_WINDOW = 2000;
export const BOOM_FACTOR = 2;
/**
 * A `newDominant` fires when a DIFFERENT lineage becomes the largest by population and
 * holds the lead for at least this many ticks — a hold requirement so a flapping tie
 * near parity does not spam events. (tunable) */
export const DOMINANCE_WINDOW = 1000;
/**
 * Ring cap on `world.lineageEvents` — an ancient world keeps only the most recent
 * events (the report only ever narrates a recent slice). (tunable) */
export const MAX_LINEAGE_EVENTS = 500;

/**
 * Ring cap on `world.eventLog`. It fires per-tick (birth/kill/extinct) and was
 * previously unbounded, so a long-lived persistent world grew it without limit —
 * inflating memory and every autosave blob, and slowing the periodic extinction scan.
 * Front-pruned like `lineageEvents`; determinism-safe (the log is never read back into
 * `tick()`; live and catch-up prune identically). (tunable) */
export const MAX_EVENT_LOG = 2000;

// ─────────────────────────────────────────────────────────────────────────────
// Phase 1 — sweep ranking (plan Task 1.5)
//
// The ranking scalarization's *shape* is pinned (so two implementers build the same
// curve); its *weights* are tunable by design. Read only by `scripts/sweep.ts`,
// never by `tick()` or `stats.ts`. These live here per the constants-ownership rule.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `extinctionEvents` is scored as a tent/band, not monotonically: reward rises from
 * 0 to this many events then falls (some drama good, total collapse bad, SPEC.md
 * §World-Health). The peak of the tent. (tunable) */
export const EXTINCT_SWEET = 5;

/** Ranking weight on `populationVariance` (rewarded — oscillation is good). (tunable) */
export const RANK_W_POP_VARIANCE = 1.0;
/** Ranking weight on `traitVariance` (rewarded — genetic diversity). (tunable) */
export const RANK_W_TRAIT_VARIANCE = 200.0;
/** Ranking weight on `speciesCount` (rewarded — diversification). (tunable) */
export const RANK_W_SPECIES = 2.0;
/** Ranking weight on `behaviorNovelty` (rewarded — behavioral diversity). (tunable) */
export const RANK_W_NOVELTY = 50.0;
/** Ranking weight on the extinction tent term. (tunable) */
export const RANK_W_EXTINCT = 5.0;
/**
 * Stagnation penalty weight: a world with high survival but near-zero
 * `populationVariance` is boring and must rank low (SPEC.md). Subtracted when a
 * long-surviving world shows little oscillation. (tunable) */
export const RANK_W_STAGNATION = 3.0;
/**
 * Chaining discount weight: a single cluster whose `maxDiameter` ≫
 * `SPECIES_COMPAT_THRESHOLD` is a cline, not diversity — discount `speciesCount`
 * reward when the diameter is inflated (guards single-linkage gaming). (tunable) */
export const RANK_W_CHAIN_DISCOUNT = 1.0;
