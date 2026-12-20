/**
 * labSummary.ts — the Laboratory's plain-language helpers, kept out of the lazy-loaded
 * component so they are testable without recharts (docs/designs/laboratory.md).
 */

import type { LabVerdict } from "../worker/lab";
import type { ParamDef } from "./params";

function fmt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** A first guess at an interesting variant: double the setting, kept inside its range. */
export function suggestedValue(def: ParamDef, current: number): number {
  const doubled = current === 0 ? def.max / 4 : current * 2;
  const v = doubled <= def.max ? doubled : current / 2;
  const stepped = Number((Math.round(v / def.step) * def.step).toFixed(6));
  return Math.min(def.max, Math.max(def.min, stepped));
}

/** One plain sentence on what the change did. */
export function summarize(label: string, control: LabVerdict, variant: LabVerdict): string {
  if (variant.extinctAt !== null && control.extinctAt === null) {
    return `With the ${label} changed, life died out ${fmt(variant.extinctAt)} ticks after the fork. Without the change it carried on.`;
  }
  if (control.extinctAt !== null && variant.extinctAt === null) {
    return `Without the change, life died out ${fmt(control.extinctAt)} ticks after the fork. With the ${label} changed, it survived.`;
  }
  if (control.extinctAt !== null && variant.extinctAt !== null) {
    return "Life died out on both branches.";
  }
  const diff = variant.score - control.score;
  if (Math.abs(diff) < 0.5) {
    return `Changing the ${label} made little difference to how interesting the world became.`;
  }
  return diff > 0
    ? `Changing the ${label} made the world more interesting: more swing, more diversity, or both.`
    : `Changing the ${label} made the world less interesting: it settled down or lost diversity.`;
}
