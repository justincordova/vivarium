/**
 * tunables.ts — the legal range of every numeric tunable.
 *
 * `tick()` trusts `world.config.tunables`, but three paths write it from untrusted
 * input: a live `setParam`, a shared `#t.KEY=` link, and a loaded/imported save. A
 * finite-but-illegal value is not harmless — a negative `HEAL_COST` makes `transfer`
 * throw mid-tick, `TICKS_PER_DAY = 0` turns the day clock into `NaN`, a fractional
 * cap silently changes what an integer comparison means. Every write path clamps
 * through here so the sim only ever sees values it was written to handle.
 *
 * The ranges are deliberately permissive (they bound what is *safe*, not what is
 * *sensible*); the sandbox is allowed to build a bad world, never a broken one.
 * Part of `sim/`: imports only sibling `sim/` modules.
 */

import { makeDefaultConfig } from "./config";
import type { Tunables } from "./types";

export interface TunableBounds {
  readonly min: number;
  readonly max: number;
  /** Round to the nearest integer before clamping (counts, ticks, caps). */
  readonly integer?: boolean;
}

const NON_NEGATIVE: TunableBounds = { min: 0, max: Number.POSITIVE_INFINITY };
const FRACTION: TunableBounds = { min: 0, max: 1 };
const POSITIVE_INT: TunableBounds = { min: 1, max: Number.POSITIVE_INFINITY, integer: true };
const REFERENT: TunableBounds = { min: 1, max: Number.POSITIVE_INFINITY };
const COUNT: TunableBounds = { min: 0, max: Number.POSITIVE_INFINITY, integer: true };
const ANY: TunableBounds = {
  min: Number.NEGATIVE_INFINITY,
  max: Number.POSITIVE_INFINITY,
};
/** Gate thresholds compare against a squashed action output in [-1, 1]. */
const GATE: TunableBounds = { min: -1, max: 1 };

/**
 * Per-key overrides of the default `NON_NEGATIVE` range. A key absent here is any
 * finite value ≥ 0 — true of the large majority (coefficients, maxima, radii).
 */
const OVERRIDES: Readonly<Partial<Record<keyof Tunables, TunableBounds>>> = {
  // tick/time — divisors and loop counts
  TICKS_PER_DAY: POSITIVE_INT,
  DAYS_PER_SEASON: POSITIVE_INT,
  // Capped at a minute: a delay past 2^31 ms overflows `setTimeout` and fires at once.
  MS_PER_TICK: { min: 1, max: 60_000, integer: true },
  MAX_OFFLINE_TICKS: COUNT,
  // probabilities
  NEWBORN_ENABLE_FRAC: FRACTION,
  WEIGHT_MUT_RATE: FRACTION,
  ENABLE_ON_RATE: FRACTION,
  ENABLE_OFF_RATE: FRACTION,
  DRIFT_RATE: FRACTION,
  TRAIT_MUT_RATE: FRACTION,
  HUE_MUT_RATE: FRACTION,
  // per-tick decay fractions
  LIGHT_DECAY: FRACTION,
  FERTILITY_SPREAD: FRACTION,
  CORPSE_DECAY_FRACTION: FRACTION,
  HYDRATION_DECAY: FRACTION,
  // caps and counts
  PLANT_CAP_PER_CELL: COUNT,
  CREATURE_CAP: POSITIVE_INT,
  REPRO_SOFT_FRAC: FRACTION,
  REPRO_CROWD_LIMIT: POSITIVE_INT,
  ALLEE_POP_THRESHOLD: COUNT,
  HUNTER_ARRIVAL_INTERVAL: COUNT,
  HUNTER_PACK: { min: 0, max: 100, integer: true },
  HUNTER_MIN_PREY: POSITIVE_INT,
  NEST_CAP: COUNT,
  TARGET_COMMIT_TICKS: COUNT,
  // gated actions
  EAT_THRESHOLD: GATE,
  DRINK_THRESHOLD: GATE,
  ATTACK_THRESHOLD: GATE,
  MATE_THRESHOLD: GATE,
  EMIT_THRESHOLD: GATE,
  NEST_THRESHOLD: GATE,
  // rule-policy fractions
  HUNGRY_FRAC: FRACTION,
  THIRSTY_FRAC: FRACTION,
  CRITICAL_FRAC: FRACTION,
  // sensor referents are divisors: a zero would feed the brain NaN
  LIGHT_SENSOR_MAX: REFERENT,
  SCENT_SENSOR_MAX: REFERENT,
  WATER_CELL_MAX: REFERENT,
  FERTILITY_CELL_MAX: REFERENT,
  // temperatures are a signed scale (the sensor tolerates TEMP_MAX <= TEMP_MIN)
  TEMP_MIN: ANY,
  TEMP_MAX: ANY,
  TEMP_BASELINE: ANY,
  // a turn is an angle per tick; more than half a revolution is meaningless
  MAX_TURN_RATE: { min: 0, max: Math.PI },
  // world-health metric cadence
  SPECIES_RECOMPUTE_INTERVAL: POSITIVE_INT,
  NOVELTY_WINDOW: POSITIVE_INT,
  NOVELTY_SAMPLE: COUNT,
};

/** The legal range of a numeric tunable. */
export function tunableBounds(key: keyof Tunables): TunableBounds {
  return OVERRIDES[key] ?? NON_NEGATIVE;
}

/**
 * Coerce `value` into `key`'s legal range, or `null` if it cannot be one (not a
 * finite number). Integer keys round first so `2.6` becomes `3`, not `2`.
 */
export function clampTunable(key: keyof Tunables, value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const b = tunableBounds(key);
  const v = b.integer ? Math.round(value) : value;
  return Math.min(b.max, Math.max(b.min, v));
}

/**
 * Clamp every numeric tunable (and every per-gene sigma, which must be ≥ 0) into
 * range, in place; a non-finite value falls back to its default. Returns `t` for
 * chaining. Iterating own keys is safe here: this is a pointwise clamp with no
 * order-dependent output.
 */
export function sanitizeTunables(t: Tunables): Tunables {
  const defaults = makeDefaultConfig().tunables as unknown as Record<string, unknown>;
  const view = t as unknown as Record<string, unknown>;
  for (const key of Object.keys(view)) {
    const v = view[key];
    if (typeof v === "number") {
      const c = clampTunable(key as keyof Tunables, v);
      view[key] = c ?? defaults[key] ?? 0;
    } else if (typeof v === "object" && v !== null) {
      const table = v as Record<string, unknown>;
      const defTable = (defaults[key] ?? {}) as Record<string, unknown>;
      for (const gene of Object.keys(table)) {
        const g = table[gene];
        if (typeof g !== "number" || !Number.isFinite(g)) table[gene] = defTable[gene] ?? 0;
        else if (g < 0) table[gene] = 0;
      }
    }
  }
  return t;
}
