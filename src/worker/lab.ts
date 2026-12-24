/**
 * lab.ts — Laboratory mode's pure core: fork one snapshot into a control and a variant
 * branch, advance both headlessly, and judge what happened after the fork
 * (SPEC §Laboratory).
 *
 * Kept out of `lab.worker.ts` so it runs under Vitest in Node. Each branch advances with
 * the SAME `tick()` + `recordHistory()` the live loop and offline catch-up use, so the
 * control branch is bit-identical to the live world's own future — any divergence is the
 * changed parameter's doing.
 */

import { HISTORY_SAMPLE_INTERVAL } from "@sim/constants";
import { countExtinctionEvents, recordHistory } from "@sim/history";
import { rankScore } from "@sim/score";
import { deserialize, type SaveBlob } from "@sim/serialize";
import { speciesClusters, type WorldHealth, worldHealth } from "@sim/stats";
import { tick } from "@sim/tick";
import type { World } from "@sim/types";
import { applySetParam } from "./commands";

/** Ticks between branch samples (the history cadence, so lab and live charts match). */
export const LAB_SAMPLE_INTERVAL = HISTORY_SAMPLE_INTERVAL;

/** The experiment's horizons, in ticks after the fork. */
export const LAB_HORIZONS = [2_000, 10_000, 30_000] as const;

export interface LabSpec {
  /** The one numeric tunable the variant branch changes. */
  key: string;
  value: number;
  /** Ticks to run after the fork; must be one of `LAB_HORIZONS`. */
  horizon: number;
}

/** One branch sample, `tick` counted from the fork. */
export interface LabSample {
  tick: number;
  population: number;
  species: number;
  plants: number;
}

interface Branch {
  world: World;
  samples: LabSample[];
  /** Ticks after the fork at which the population first hit zero, or null. */
  extinctAt: number | null;
}

export interface Lab {
  spec: LabSpec;
  forkTick: number;
  /** Ticks run so far, counted from the fork. */
  elapsed: number;
  control: Branch;
  variant: Branch;
}

/** A branch's verdict: world health over the post-fork window, plus its rank score. */
export interface LabVerdict {
  health: WorldHealth;
  score: number;
  extinctAt: number | null;
}

/**
 * One chart point. Species is clustered here rather than read from world history: history
 * only re-clusters every `SPECIES_RECOMPUTE_INTERVAL` WORLD ticks, which neither lines up
 * with ticks-since-fork nor resolves a short experiment.
 */
function sampleOf(world: World, elapsed: number): LabSample {
  return {
    tick: elapsed,
    population: world.creatures.length,
    species: speciesClusters(world).count,
    plants: world.plants.length,
  };
}

function branch(world: World): Branch {
  const start = sampleOf(world, 0);
  return { world, samples: [start], extinctAt: start.population === 0 ? 0 : null };
}

/**
 * Fork `blob` into two branches. The variant gets `spec.key = spec.value` (clamped to
 * the tunable's legal range) and is marked hand-edited, since its origin no longer
 * reproduces it. Throws on an unknown key or horizon, or a blob `deserialize` rejects.
 */
export function createLab(blob: SaveBlob, spec: LabSpec): Lab {
  if (!(LAB_HORIZONS as readonly number[]).includes(spec.horizon)) {
    throw new Error(`unsupported horizon ${spec.horizon}`);
  }
  const control = deserialize(blob);
  const variant = deserialize(blob);
  if (!applySetParam(variant, spec.key, spec.value)) {
    throw new Error(`cannot set ${spec.key} to ${spec.value}`);
  }
  if (variant.origin !== null) variant.origin.edited = true;
  return {
    spec,
    forkTick: control.tick,
    elapsed: 0,
    control: branch(control),
    variant: branch(variant),
  };
}

function advanceBranch(b: Branch, elapsed: number): void {
  tick(b.world);
  recordHistory(b.world);
  if (elapsed % LAB_SAMPLE_INTERVAL !== 0) return;
  const s = sampleOf(b.world, elapsed);
  const prev = b.samples[b.samples.length - 1];
  if (s.population === 0 && prev !== undefined && prev.population > 0 && b.extinctAt === null) {
    b.extinctAt = elapsed;
  }
  b.samples.push(s);
}

/** Advance both branches by up to `ticks`, stopping at the horizon. Returns true when done. */
export function advanceLab(lab: Lab, ticks: number): boolean {
  const end = Math.min(lab.spec.horizon, lab.elapsed + Math.max(0, Math.floor(ticks)));
  while (lab.elapsed < end) {
    lab.elapsed++;
    advanceBranch(lab.control, lab.elapsed);
    advanceBranch(lab.variant, lab.elapsed);
  }
  return lab.elapsed >= lab.spec.horizon;
}

/** Judge one branch on what happened after the fork. */
export function verdict(b: Branch, elapsed: number): LabVerdict {
  const health = worldHealth(b.world, {
    populationSeries: b.samples.map((s) => s.population),
    // Bloodlines lost since the fork (the world's tick minus ticks run is the fork tick).
    extinctionEvents: countExtinctionEvents(b.world, b.world.tick - elapsed),
  });
  health.survivalTicks = b.extinctAt ?? elapsed;
  return { health, score: rankScore(health, elapsed), extinctAt: b.extinctAt };
}
