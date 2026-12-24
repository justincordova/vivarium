/**
 * world.ts — `createWorld`: founder spawning, plant pre-seeding, field init.
 *
 * `tick.ts` and the headless harness need a valid initial world, and the
 * conservation gate must hold from tick 0 (SPEC.md §Initial Conditions, §Energy).
 *
 * **Conservation at tick 0 is load-bearing:** all energy starts in `solarReservoir`
 * and is *transferred out* into founders/plants — never minted — so
 * `totalEnergy(createWorld(...)) === config.initialSolarReservoir` exactly. Water is
 * placed in the water field at creation and drawn into founder hydration, so
 * `totalWater` equals the placed field total. Both use `energy.ts` transfer helpers.
 *
 * Determinism: genome jitter and placement both draw from the `spawn` sub-stream
 * (SPEC.md §Initial Conditions). Part of `sim/`.
 */

import { arrowCount } from "./brain";
import * as C from "./constants";
import { cellCompartment, fieldCompartment, transfer } from "./energy";
import { TRAIT_GENES, TRAIT_RANGE, type TraitGene } from "./genetics";
import { registerLineage } from "./history";
import { createRngBundle, gaussian } from "./rng";
import { generateTerrain } from "./terrain";
import { maxHealth } from "./tick";
import {
  type Allele,
  Biome,
  type Config,
  type Creature,
  type Fields,
  type Genome,
  type Plant,
  type PlantGenome,
  type RNG,
  type World,
} from "./types";

// ── Seed genome templates (viable starting points, SPEC.md §Initial Conditions) ─

/** Midpoint expressed value of a trait's legal range — the "viable seed" default. */
function midTrait(gene: TraitGene): number {
  const [lo, hi] = TRAIT_RANGE[gene];
  return (lo + hi) / 2;
}

/** A shared seed brain template all founders are lightly-jittered copies of. */
interface BrainTemplate {
  weightsA: Float32Array;
  weightsB: Float32Array;
  enabledA: Uint8Array;
  enabledB: Uint8Array;
}

// Arrow-index helpers for the pinned patchbay layout (must match brain.ts), for a
// given hidden-neuron count `H` (world-creation geometry — the enlargement experiment
// runs H≠10 fresh worlds):
//   sensors→hidden:  s*H + h ; hidden→hidden: SH + j*H + h ; hidden→actions: SH+HH + h*ACTIONS + a.
function arrowSensorHidden(s: number, h: number, H: number): number {
  return s * H + h;
}
function arrowHiddenAction(h: number, a: number, H: number): number {
  return C.SENSORS * H + H * H + h * C.ACTIONS + a;
}

/**
 * Overlay the "minimal and clumsy" seed wiring onto a template (SPEC.md §Initial
 * Conditions — "enough enabled arrows to move toward food and toward mates, nothing
 * more"). Enables + weights a tiny purposeful sub-circuit on top of the sparse random
 * base so a patchbay cold start can actually forage and seek mates instead of drifting
 * randomly (a noise brain would fail to bootstrap the sexual population). Everything
 * still evolves from here — the overlay is a starting bias, not a fixed policy.
 *
 * The circuit (both homologs identical so the expressed mean equals it):
 *   - food angle (sensor 6)  → hidden 0 → turn (action 0): steer toward food.
 *   - mate angle (sensor 10) → hidden 0 → turn: steer toward a mate too.
 *   - bias (sensor 0)        → hidden 1 → accelerate (action 1): a forward drive.
 *   - bias (sensor 0)        → hidden 2 → eat/mate gates (actions 2,5): try to
 *     eat/mate when a target is in reach (the resolve path still gates on reach).
 */
/**
 * Public wrapper (used by the god-power spawn path in `worker/commands.ts`): overlay the
 * minimal forage/mate seed circuit onto any brain arrays (weightsA/B + enabledA/B). A
 * god-spawned patchbay creature otherwise gets an all-disabled brain and cannot act —
 * it would just sit there (the exact "spawned creatures stand still" symptom). This gives
 * it the same purposeful starting bias founders get; everything still evolves from there.
 */
export function seedBrainWiring(brain: BrainTemplate, hidden: number): void {
  applySeedWiring(brain, hidden);
}

function applySeedWiring(t: BrainTemplate, H: number): void {
  const wire = (k: number, w: number): void => {
    t.weightsA[k] = w;
    t.weightsB[k] = w;
    t.enabledA[k] = 1;
    t.enabledB[k] = 1;
  };
  // Steering toward food/mate: a positive angle sensor drives a positive turn via
  // hidden 0. tanhApprox is monotone through 0, so sign is preserved.
  wire(arrowSensorHidden(6, 0, H), 1.5); // food angle → hidden 0
  wire(arrowSensorHidden(10, 0, H), 1.0); // mate angle → hidden 0
  wire(arrowHiddenAction(0, 0, H), 1.5); // hidden 0 → turn
  // Forward drive from bias via hidden 1.
  wire(arrowSensorHidden(0, 1, H), 1.0); // bias → hidden 1
  wire(arrowHiddenAction(1, 1, H), 1.5); // hidden 1 → accelerate
  // Eat/mate intent from bias via hidden 2 (gates fire above threshold; reach still
  // enforced downstream so this is "attempt when adjacent", not "always fire").
  wire(arrowSensorHidden(0, 2, H), 1.0); // bias → hidden 2
  wire(arrowHiddenAction(2, 2, H), 2.0); // hidden 2 → eat
  wire(arrowHiddenAction(2, 5, H), 2.0); // hidden 2 → mate
  // Attack shares hidden 2 with eat because for a carnivore attacking *is* eating:
  // `classifyFood` marks weaker agents as food, so the food-angle→turn arrow above can
  // steer a carnivore at prey, and `tryAttack` strikes the nearest prey (`plan.preyId`).
  // Without this one arrow the `Attack` output is the only action no seed circuit can
  // reach, so predation never occurs, carnivory cannot be selected on (a trait needs the
  // behavior to exist before it can be scored), and predator–prey oscillation never
  // starts. Not a standing drain: with no prey in sight there is no target, and an
  // out-of-reach one returns *before* the attack cost is charged, so this is "strike when
  // adjacent to prey".
  wire(arrowHiddenAction(2, 4, H), 2.0); // hidden 2 → attack
  // Nest intent from kin proximity via hidden 3 (Society, Phase 7A): when same-lineage
  // kin are nearby (KinDensity, sensor 23) the creature attempts to build/reinforce a
  // home. This makes nesting *reachable* from a cold start (like the forage/mate seed
  // above) — evolution still decides whether to keep, strengthen, or discard it; nesting
  // costs energy and only pays off where sheltering helps, so it is selected, not scripted.
  wire(arrowSensorHidden(23, 3, H), 1.6); // KinDensity → hidden 3
  wire(arrowSensorHidden(0, 3, H), 0.3); // bias → hidden 3 (small standing drive)
  wire(arrowHiddenAction(3, 7, H), 1.8); // hidden 3 → nest
  // Drink intent from standing water via hidden 4 (Living World, Phase 6). Before
  // terrain, water was a uniform field and an unwired cold start stayed hydrated by
  // accident; terrain made water real geography, so a founder with no drink arrow
  // dehydrates no matter where it wanders. `LocalWater` (sensor 14) is the same scalar
  // the rule policy gates thirst on. The reachable circuit is "drink where it is wet",
  // not "path to water": wandering crosses shorelines, drinking there pays, and evolution
  // can build the pathing on top from `WaterAhead`/`WaterSide` (19/20). Same contract as
  // the forage/mate/nest seeds — a starting bias that makes the action *reachable*, not a
  // scripted policy.
  wire(arrowSensorHidden(14, 4, H), 2.0); // LocalWater → hidden 4
  wire(arrowHiddenAction(4, 3, H), 2.0); // hidden 4 → drink
}

/**
 * Build the single shared founder brain template. Founders are *copies* of this with
 * light per-arrow jitter, so their expressed brains stay within
 * `SPECIES_COMPAT_THRESHOLD` of each other and the initial population is one
 * interbreeding species (SPEC.md §Initial Conditions — "copies of a small number of
 * viable seed genomes"). Independent random brains would put founders ~10× past the
 * compatibility threshold and no one could mate.
 *
 * For `brainKind:'patchbay'` a minimal purposeful sub-circuit is overlaid (see
 * `applySeedWiring`) so a cold start can forage/seek mates. For `brainKind:'rule'`
 * the template is left as the sparse random base — the rule policy ignores the brain
 * arrays, so overlaying wiring there would needlessly perturb the (determinism-tested)
 * rule-world founder fingerprints for no behavioral gain.
 */
function makeBrainTemplate(
  spawn: RNG,
  brainKind: Config["brainKind"],
  hidden: number,
): BrainTemplate {
  const arrows = arrowCount(hidden);
  const weightsA = new Float32Array(arrows);
  const weightsB = new Float32Array(arrows);
  const enabledA = new Uint8Array(arrows);
  const enabledB = new Uint8Array(arrows);
  for (let i = 0; i < arrows; i++) {
    const w = gaussian(spawn) * 0.5;
    weightsA[i] = w;
    weightsB[i] = w;
    const on = spawn.next() < C.NEWBORN_ENABLE_FRAC ? 1 : 0;
    enabledA[i] = on;
    enabledB[i] = on;
  }
  const template = { weightsA, weightsB, enabledA, enabledB };
  if (brainKind === "patchbay") applySeedWiring(template, hidden);
  return template;
}

/** The body a hunter starts with: bigger, faster and fiercer than the grazers it lives on. */
export const HUNTER_BODY = { size: 5, speed: 5, diet: 0.9, aggression: 4 } as const;

/** Build a founder genome: a lightly-jittered copy of the shared brain template. */
function makeFounderGenome(spawn: RNG, template: BrainTemplate, carnivore: boolean): Genome {
  const jitter = (base: number, gene: TraitGene): Allele => {
    const [lo, hi] = TRAIT_RANGE[gene];
    const span = (hi - lo) * 0.05; // ±5% of range, lightly randomized
    const a = clamp(base + gaussian(spawn) * span, lo, hi);
    const b = clamp(base + gaussian(spawn) * span, lo, hi);
    return [a, b];
  };

  // Small per-arrow weight jitter around the shared template — keeps founders within
  // the compatibility threshold while adding variation. Arrow count comes from the
  // template (sized to config.hidden), so HIDDEN=20 fresh worlds work unchanged.
  const arrows = template.weightsA.length;
  const weightsA = new Float32Array(arrows);
  const weightsB = new Float32Array(arrows);
  const enabledA = new Uint8Array(arrows);
  const enabledB = new Uint8Array(arrows);
  for (let i = 0; i < arrows; i++) {
    weightsA[i] = (template.weightsA[i] as number) + gaussian(spawn) * 0.02;
    weightsB[i] = (template.weightsB[i] as number) + gaussian(spawn) * 0.02;
    enabledA[i] = template.enabledA[i] as number;
    enabledB[i] = template.enabledB[i] as number;
  }

  const g = { weightsA, weightsB, enabledA, enabledB } as Genome;
  for (const gene of TRAIT_GENES) g[gene] = jitter(midTrait(gene), gene);
  // Override to a viable *seed phenotype* (SPEC.md §Initial Conditions: founders are
  // lightly-randomized copies of viable seed genomes — mid-range is not necessarily
  // viable). These bootstrap values let founders feed and mate at moderate energy;
  // everything still evolves from here. (Phase-0 provisional; Phase 1 sweeps.)
  const seedGene = (gene: TraitGene, base: number): void => {
    g[gene] = jitter(base, gene);
  };
  seedGene("size", carnivore ? HUNTER_BODY.size : 3);
  seedGene("speed", carnivore ? HUNTER_BODY.speed : 4);
  seedGene("metabolism", 1);
  // A minority of founders are carnivores (high diet + aggression) so predator–prey
  // dynamics exist from tick 0 and the ecosystem loop includes real kills; the rest
  // are herbivores. Both evolve freely from here.
  seedGene("diet", carnivore ? HUNTER_BODY.diet : 0.1);
  seedGene("aggression", carnivore ? HUNTER_BODY.aggression : 1);
  seedGene("senseRadius", FOUNDER_SENSE_RADIUS);
  seedGene("matingThreshold", 140); // fed enough to mate (throttles breeding)
  seedGene("offspringInvestment", 90); // costly but lets survivors rebuild after a trough
  seedGene("maxLifespan", 2000);
  seedGene("digestionEfficiency", 0.8);
  seedGene("sociality", 0.5); // neutral midpoint — evolution explores solitary↔gregarious
  g.hue = [spawn.next() * 360, spawn.next() * 360];
  return g;
}

function makePlantGenome(spawn: RNG): PlantGenome {
  const a = (lo: number, hi: number): Allele => {
    const mid = (lo + hi) / 2;
    const span = (hi - lo) * 0.05;
    return [
      clamp(mid + gaussian(spawn) * span, lo, hi),
      clamp(mid + gaussian(spawn) * span, lo, hi),
    ];
  };
  // Founder plants start easy to eat (low toughness) and modestly sized so the
  // herbivore bootstrap has accessible food; toughness evolves up under grazing
  // pressure (Phase-0 provisional seeding).
  const low = (lo: number, hi: number): Allele => [
    clamp(lo + gaussian(spawn) * (hi - lo) * 0.1, lo, hi),
    clamp(lo + gaussian(spawn) * (hi - lo) * 0.1, lo, hi),
  ];
  return {
    maxSize: a(80, 200),
    height: a(0, 10),
    dispersal: a(0, 50),
    toughness: low(0, 0.2),
    seedInvestment: a(1, 100),
    maxAge: a(10, 100000),
    hue: [spawn.next() * 360, spawn.next() * 360],
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ── World creation ───────────────────────────────────────────────────────────

/** Per-founder starting energy/hydration and per-plant starting energy (tunable). */
const FOUNDER_START_ENERGY = 300;
const FOUNDER_START_HYDRATION = 150;
const PLANT_START_ENERGY = 60;
/** Plants pre-seeded at moderate density: this many per founder. */
const PLANTS_PER_FOUNDER = 5;
/** Initial fertility placed per grid cell so plants can photosynthesize from tick 0. */
const INITIAL_FERTILITY_PER_CELL = 50;
/**
 * The `senseRadius` every founder is seeded at, world units.
 *
 * Exported because it is half of the world's **encounter density** —
 * `(CREATURE_CAP / area) × π × FOUNDER_SENSE_RADIUS²`, the quantity that decides whether
 * creatures ever meet. Phase 6 changed the world area without it and nothing noticed, so
 * `tests/sim/world-scale.test.ts` now asserts the resulting density directly rather than
 * letting the two drift apart again.
 */
export const FOUNDER_SENSE_RADIUS = 25;

/** Number of spatial demes founders cluster into (SPEC.md §Initial Conditions). */
const DEME_COUNT = 4;
/** Radius of a deme cluster, world units. */
const DEME_RADIUS = 15;
/**
 * Initial water placed per grid cell (drawn into founder hydration).
 *
 * Exported because it is the only fixed handle on the field's real magnitude: seeding
 * CONCENTRATES this into water-biome cells, so the per-lake-cell level is
 * `cells * this / waterCells` and is map-dependent. The render overlay needs that scale
 * to normalize against (see `waterRenderMax` in worker/frame.ts) — the `WATER_CELL_MAX`
 * sensor constant is ~30x too small and clamps every lake to a flat 1.0.
 */
export const INITIAL_WATER_PER_CELL = 200;

function emptyFields(cells: number): Fields {
  return {
    light: new Int32Array(cells),
    fertility: new Int32Array(cells),
    water: new Int32Array(cells),
    temperature: new Float32Array(cells).fill(20),
    scent: new Float32Array(cells),
  };
}

function cellIndex(config: Config, x: number, y: number): number {
  const col = Math.min(config.gridCols - 1, Math.floor((x / config.worldWidth) * config.gridCols));
  const row = Math.min(config.gridRows - 1, Math.floor((y / config.worldHeight) * config.gridRows));
  return row * config.gridCols + col;
}

/**
 * Create a fresh, conservation-valid world from a seed + config. All energy begins
 * in `solarReservoir` and is transferred out to founders/plants; all water begins
 * in the water field and is drawn into founder hydration.
 */
export function createWorld(seed: number, config: Config): World {
  const cells = config.gridCols * config.gridRows;
  const fields = emptyFields(cells);
  const rng = createRngBundle(seed);
  const spawn = rng.spawn;

  // Authored terrain (read-only during ticks). Generated from its own sub-stream so it
  // never perturbs the other streams' sequences.
  const terrain = generateTerrain(config, rng.terrain);

  // Seed water CONCENTRATED into water-biome cells, but conserve the exact declared
  // total (`cells * INITIAL_WATER_PER_CELL`). Water cells get a high share, land cells a
  // low baseline; any integer rounding remainder is deposited into water cells (or cell
  // 0) so the sum is bit-exact — nothing is minted or lost (closed ledger).
  const totalWater = cells * INITIAL_WATER_PER_CELL;
  let waterCellCount = 0;
  for (let i = 0; i < cells; i++) if (terrain.biome[i] === Biome.Water) waterCellCount++;
  const LAND_BASE = Math.floor(INITIAL_WATER_PER_CELL * 0.25);
  let placed = 0;
  if (waterCellCount === 0) {
    // No water biome (degenerate map) → fall back to the uniform fill.
    for (let i = 0; i < cells; i++) {
      fields.water[i] = INITIAL_WATER_PER_CELL;
      placed += INITIAL_WATER_PER_CELL;
    }
  } else {
    const landTotal = LAND_BASE * (cells - waterCellCount);
    const perWater = Math.floor((totalWater - landTotal) / waterCellCount);
    for (let i = 0; i < cells; i++) {
      const w = terrain.biome[i] === Biome.Water ? perWater : LAND_BASE;
      fields.water[i] = w;
      placed += w;
    }
  }
  // Deposit any remainder to keep totalWater exact (conservation guard).
  let remainder = totalWater - placed;
  for (let i = 0; i < cells && remainder > 0; i++) {
    if (waterCellCount === 0 || terrain.biome[i] === Biome.Water) {
      fields.water[i] = (fields.water[i] as number) + 1;
      remainder--;
    }
  }
  // Defensive conservation guard: the loop above always fully drains `remainder` (it is
  // < the number of eligible cells by construction), so this is unreachable today — kept
  // only so a future change to the seeding math can never silently leak water.
  if (remainder > 0) fields.water[0] = (fields.water[0] as number) + remainder;

  const world: World = {
    config,
    tick: 0,
    solarReservoir: config.initialSolarReservoir,
    creatures: [],
    plants: [],
    corpses: [],
    nests: [],
    creatureIds: [],
    nextId: 0,
    fields,
    terrain,
    rng,
    eventLog: [],
    history: [],
    lineageRoots: {},
    lineageEvents: [],
    dominant: null,
    rootPopSnapshots: [],
    lastSavedRealTime: 0,
    // Terrarium: a new world starts with a full stewardship budget.
    influence: C.INFLUENCE_MAX,
    origin: { seed, config: structuredClone(config), edited: false },
  };

  const reservoir = fieldCompartment(world, "solarReservoir");

  // Seed initial fertility from the reservoir (drawn, never minted) so plants can
  // photosynthesize from tick 0 rather than waiting for the first corpse/decay.
  for (let i = 0; i < cells; i++) {
    transfer(reservoir, cellCompartment(fields.fertility, i), INITIAL_FERTILITY_PER_CELL);
  }

  // Deme centers, drawn from the spawn stream.
  const demeCenters: [number, number][] = [];
  for (let d = 0; d < DEME_COUNT; d++) {
    demeCenters.push([spawn.next() * config.worldWidth, spawn.next() * config.worldHeight]);
  }

  // One shared seed brain; every founder is a lightly-jittered copy (so they form one
  // interbreeding species). Patchbay founders get the minimal purposeful seed wiring.
  const brainTemplate = makeBrainTemplate(spawn, config.brainKind, config.hidden);

  // Founders: clustered into demes; genome jitter + placement from `spawn`.
  for (let f = 0; f < config.founderCount; f++) {
    const deme = demeCenters[f % DEME_COUNT] as [number, number];
    const x = clamp(deme[0] + (spawn.next() * 2 - 1) * DEME_RADIUS, 0, config.worldWidth);
    const y = clamp(deme[1] + (spawn.next() * 2 - 1) * DEME_RADIUS, 0, config.worldHeight);
    // ~17% of founders are carnivores so predation reliably occurs across seeds
    // without over-predating the bootstrap population.
    const genome = makeFounderGenome(spawn, brainTemplate, f % 6 === 0);

    const creature: Creature = {
      id: world.nextId++,
      parentId: null,
      x,
      y,
      heading: spawn.next() * 2 * Math.PI,
      vx: 0,
      vy: 0,
      energy: 0,
      hydration: 0,
      health: 0,
      age: 0,
      genome,
      hidden: new Float32Array(config.hidden),
      ruleState: { mode: "wander", targetId: -1, targetKind: "none", committedTicks: 0 },
      actionWindow: new Float32Array(C.ACTIONS),
    };
    creature.health = maxHealth(creature, config.tunables);
    // Draw starting energy from the reservoir and hydration from the local water cell.
    transfer(reservoir, fieldCompartment(creature, "energy"), FOUNDER_START_ENERGY);
    const waterCell = cellCompartment(fields.water, cellIndex(config, x, y));
    const hyd = Math.min(FOUNDER_START_HYDRATION, waterCell.get());
    transfer(waterCell, fieldCompartment(creature, "hydration"), hyd);

    world.creatures.push(creature);
    world.creatureIds.push(creature.id);
    // A founder is its own lineage root (Phase 5A.3).
    registerLineage(world, creature.id, null);
  }

  // Plants: pre-seeded at moderate density, placed from `spawn`; energy from reservoir.
  const plantCount = config.founderCount * PLANTS_PER_FOUNDER;
  for (let p = 0; p < plantCount; p++) {
    const x = spawn.next() * config.worldWidth;
    const y = spawn.next() * config.worldHeight;
    const plant: Plant = {
      id: world.nextId++,
      parentId: null,
      x,
      y,
      energy: 0,
      age: 0,
      genome: makePlantGenome(spawn),
    };
    transfer(reservoir, fieldCompartment(plant, "energy"), PLANT_START_ENERGY);
    world.plants.push(plant);
  }

  return world;
}
