/**
 * params.ts — the curated, player-facing world settings: the control panel's sliders and
 * the Laboratory's one variable (docs/designs/laboratory.md). Defaults come from the
 * sim's own config so a retuned constant can never leave a slider showing a stale value.
 */

import { makeDefaultConfig } from "@sim/config";
import type { Tunables } from "@sim/types";

/** A live-editable numeric tunable: key, label, range, default, and value formatting. */
export interface ParamDef {
  key: keyof Tunables & string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  digits: number;
}

const DEFAULTS = makeDefaultConfig().tunables;

function param(
  key: keyof Tunables & string,
  label: string,
  min: number,
  max: number,
  step: number,
  digits: number,
): ParamDef {
  const def = DEFAULTS[key];
  if (typeof def !== "number") throw new Error(`${key} is not a numeric tunable`);
  return { key, label, min, max, step, def, digits };
}

// SPEC.md §Mutation names MUT_GLOBAL as the central knob, so it leads.
export const PARAMS: readonly ParamDef[] = [
  param("MUT_GLOBAL", "mutation rate", 0, 8, 0.1, 1),
  param("METABOLIC_COST_COEF", "metabolism", 0, 0.3, 0.005, 3),
  param("PLANT_GROWTH_MAX", "plant growth", 1, 60, 1, 0),
  param("HYDRATION_DECAY", "thirst rate", 0, 0.08, 0.001, 3),
  param("TICKS_PER_DAY", "day length", 200, 4000, 100, 0),
  param("CREATURE_CAP", "creature cap", 20, 400, 10, 0),
];

export function formatParam(n: number, digits: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
