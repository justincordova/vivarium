/**
 * tick.ts — the engine: `sense → think → act → resolve`, double-buffered.
 *
 * Composes every prior `sim/` module. Built last because it depends on all of them
 * (SPEC.md §"The Tick Loop"). Two load-bearing invariants gate this file:
 *   - **Determinism**: two runs from the same seed are bit-identical after N ticks.
 *     Iteration is index-based over stable id arrays; order is seeded-shuffle for
 *     agent actions and ascending-id for removals/plants; no `Set`/`Object.keys`.
 *   - **Conservation**: `totalEnergy`/`totalWater` are exactly equal before and
 *     after every tick. Every transfer goes through `energy.ts` helpers; every
 *     metabolic/action cost routes to `solarReservoir` as heat (SPEC.md §Energy
 *     step 4). All costs are integer quanta via `toQuantum`.
 *
 * Part of `sim/`.
 */

import type { Intents, Percept, RuleContext } from "./brain";
import { derive, patchbayThinkCached, ruleThink, tanhApprox } from "./brain";
// Fixed brain-skeleton dimension (NOT a tunable — the umwelt length is permanent per
// SPEC.md §Sensors; a change is a version bump, so it is read from constants directly
// like world.ts does, not from world.config.tunables).
import { INFLUENCE_MAX, INFLUENCE_REFILL_TICKS, SENSORS } from "./constants";
import {
  CellCursor,
  type Compartment,
  cellCompartment,
  EnergyCursor,
  fieldCompartment,
  toQuantum,
  transfer,
  transferCells,
  transferUpTo,
} from "./energy";
import * as fm from "./fmath";
import { crossover, expressedDistance, expressTrait, mutate, plantSeed } from "./genetics";
import { pushEvent, registerLineage } from "./history";
import { arriveHunters } from "./place";
import { localDensity, SpatialHash, type SpatialPoint } from "./spatial";
import { growthMultiplier, moveCostMultiplier } from "./terrain";
import {
  Action,
  Biome,
  type Config,
  type Corpse,
  type Creature,
  type DerivedBrain,
  type Nest,
  type Plant,
  Sensor,
  type World,
} from "./types";

// ── Expressed-trait helpers ──────────────────────────────────────────────────

export function maxEnergy(c: Creature, t: Config["tunables"]): number {
  return t.MAX_ENERGY_BASE + t.MAX_ENERGY_PER_SIZE * expressTrait(c.genome.size);
}
export function maxHydration(c: Creature, t: Config["tunables"]): number {
  return t.MAX_HYDRATION_BASE + t.MAX_HYDRATION_PER_SIZE * expressTrait(c.genome.size);
}
export function maxHealth(c: Creature, t: Config["tunables"]): number {
  return (
    t.MAX_HEALTH_BASE +
    t.MAX_HEALTH_PER_SIZE * expressTrait(c.genome.size) +
    t.MAX_HEALTH_PER_ARMOR * expressTrait(c.genome.armor)
  );
}
function reach(c: Creature, t: Config["tunables"]): number {
  return t.REACH_BASE + t.REACH_PER_SIZE * expressTrait(c.genome.size);
}
function attackPower(c: Creature): number {
  return expressTrait(c.genome.aggression) * expressTrait(c.genome.size);
}
function defenseScale(c: Creature): number {
  return Math.max(
    expressTrait(c.genome.size),
    expressTrait(c.genome.armor) * expressTrait(c.genome.size),
  );
}

/** Relative angle from `c`'s heading to a point, in the pinned `[−1,1]` convention. */
function relAngle(c: Creature, tx: number, ty: number): number {
  const abs = fm.atan2(ty - c.y, tx - c.x);
  return wrapAngle(abs - c.heading) / Math.PI;
}

/**
 * The direction `(dx, dy)` in `c`'s own frame, as unit components: `ahead` (+ in front,
 * − behind) and `side` (+ the way a positive turn goes). A zero vector stays zero.
 */
export function bodyDirection(
  c: Creature,
  dx: number,
  dy: number,
): { ahead: number; side: number } {
  const len = fm.hypot(dx, dy);
  if (len === 0) return { ahead: 0, side: 0 };
  const hx = fm.cos(c.heading);
  const hy = fm.sin(c.heading);
  return { ahead: (dx * hx + dy * hy) / len, side: (dy * hx - dx * hy) / len };
}

/**
 * Sensor 17: the relative angle (as `relAngle`) of the way back into the world, scaled by
 * how near its edge is — 0 beyond `radius` of every wall, rising to full strength at one.
 * Turning the way it points leads away from the wall; in a corner it points between both.
 */
export function edgeAngle(c: Creature, config: Config, radius: number): number {
  const nearness = (d: number): number => (d < radius ? 1 - d / radius : 0);
  const dx = nearness(c.x) - nearness(config.worldWidth - c.x);
  const dy = nearness(c.y) - nearness(config.worldHeight - c.y);
  if (dx === 0 && dy === 0) return 0;
  return relAngle(c, c.x + dx, c.y + dy) * Math.min(1, fm.hypot(dx, dy));
}

/**
 * Fold an angle into `[−π, π)` in O(1). Headings are wrapped every turn so they stay
 * small: an unwrapped heading drifts without bound over a persistent world's life,
 * and both loop-based folding and Float32 frame encoding degrade with its magnitude.
 */
export function wrapAngle(a: number): number {
  const turn = 2 * Math.PI;
  return a - turn * Math.floor((a + Math.PI) / turn);
}

function dist(ax: number, ay: number, bx: number, by: number): number {
  return fm.hypot(ax - bx, ay - by);
}

// ── Immutable prior-state snapshot (double-buffering) ────────────────────────

interface Snapshot {
  creatures: readonly Creature[];
  /** id → creature, for O(1) percept-to-entity resolution. */
  byId: Map<number, Creature>;
  hash: SpatialHash;
  /**
   * Plants indexed directly (a plant never moves, and `world.plants` is only replaced
   * in the resolve phase after every creature has acted), so a query yields the plant
   * objects with no per-tick copy and no id→plant map over tens of thousands.
   */
  plantHash: SpatialHash<Plant>;
  /**
   * Corpses, indexed like plants. Meat is a food source, so it must be PERCEIVABLE:
   * `tryEat`'s corpse branch can only fire if `plan.foodId` can name a corpse, and
   * `foodId` comes solely from the food percept built off these hashes.
   */
  corpseHash: SpatialHash<Corpse>;
  /** Whether `world.plants`/`world.corpses` are id-ascending (see `findById`). */
  plantsSorted: boolean;
  corpsesSorted: boolean;
  /** committed mate-target per creature id, from the prior tick (for rendezvous). */
  committedTargetById: Map<number, number>;
}

/** Cell size for the per-tick spatial hashes (world units). Bounds neighbor queries. */
const HASH_CELL = 10;

function snapshot(world: World): Snapshot {
  // Creatures DO move during the act phase, so their index is over frozen copies.
  const pts: SpatialPoint[] = world.creatures.map((c) => ({ id: c.id, x: c.x, y: c.y }));
  const committed = new Map<number, number>();
  const byId = new Map<number, Creature>();
  for (let i = 0; i < world.creatures.length; i++) {
    const c = world.creatures[i] as Creature;
    committed.set(c.id, c.ruleState.targetId);
    byId.set(c.id, c);
  }
  return {
    creatures: world.creatures.slice(),
    byId,
    hash: new SpatialHash(pts, HASH_CELL),
    plantHash: new SpatialHash(world.plants, HASH_CELL),
    plantsSorted: idsAscending(world.plants),
    corpseHash: new SpatialHash(world.corpses, HASH_CELL),
    corpsesSorted: idsAscending(world.corpses),
    committedTargetById: committed,
  };
}

/** Whether `arr` is in strictly ascending id order (what `findById` can binary-search). */
function idsAscending(arr: readonly { id: number }[]): boolean {
  for (let i = 1; i < arr.length; i++) {
    if ((arr[i] as { id: number }).id <= (arr[i - 1] as { id: number }).id) return false;
  }
  return true;
}

/**
 * The entity with `id` in an id-keyed array. `world.plants`/`world.corpses` are kept in
 * ascending id order (ids are minted monotonically and appended; removal filters in
 * order), so `sorted` is normally true and this is a binary search. An array that is
 * not sorted (a hand-edited save) gets a linear scan — slower, never wrong.
 */
function findById<T extends { id: number }>(
  arr: readonly T[],
  id: number,
  sorted: boolean,
): T | undefined {
  if (!sorted) return arr.find((e) => e.id === id);
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const m = arr[mid] as T;
    if (m.id === id) return m;
    if (m.id < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return undefined;
}

// ── Sense: build a RuleContext for one creature from the snapshot ────────────

function classifyFood(self: Creature, other: Creature, t: Config["tunables"]): boolean {
  // Carnivore-leaning creatures perceive living agents as food, bar other hunters and
  // those they are too likely to lose to. Neither may hide easier prey behind it. The
  // shelter just past 0.5 is load-bearing: letting hunters eat omnivores too emptied a
  // world of grazers (docs/findings/carnivore-niche.md).
  return (
    expressTrait(self.genome.diet) > 0.5 &&
    expressTrait(other.genome.diet) <= 0.5 &&
    attackPower(self) >= t.ATTACK_MIN_ODDS * defenseScale(other)
  );
}
function isThreat(self: Creature, other: Creature, t: Config["tunables"]): boolean {
  // Require the other to be *substantially* stronger (a margin) before it registers
  // as a threat — otherwise near-peers all flee each other and never feed/mate,
  // starving the bootstrap. (Phase-0 provisional; Phase 1 sweeps THREAT_MARGIN.)
  return attackPower(other) > defenseScale(self) * t.THREAT_MARGIN;
}
function isMate(self: Creature, other: Creature, t: Config["tunables"], scarce: boolean): boolean {
  // The cheap energy gate first, then the genetic distance over each creature's cached
  // expressed brain (the same value `distance` would re-derive from both genomes).
  // When mates are scarce any partner will do: a small population drifts apart until
  // nobody is compatible, then dies of old age (docs/findings/late-game-floor.md).
  return (
    other.energy > expressTrait(other.genome.matingThreshold) &&
    (scarce || expressedDistance(expressed(self), expressed(other), t) < t.SPECIES_COMPAT_THRESHOLD)
  );
}

/**
 * A creature's expressed brain, derived once and cached on `creature.derived` — the
 * same cache the patchbay forward pass reads. A pure function of the genome, which is
 * fixed for a creature's life except through a god-power edit (which clears the cache).
 */
function expressed(c: Creature): DerivedBrain {
  if (c.derived === undefined) c.derived = derive(c.genome);
  return c.derived;
}

function senseContext(
  self: Creature,
  snap: Snapshot,
  world: World,
): {
  ctx: RuleContext;
  food: Percept | null;
  mate: Percept | null;
  threat: Percept | null;
  /** Nearest creature this one could eat — what an attack strikes, whatever food is closer. */
  prey: Percept | null;
  mateInReachFull: boolean;
  /** The 24-element sensor vector (SPEC.md §Sensors) — the patchbay `think` input. */
  senses: Float32Array;
} {
  const t = world.config.tunables;
  const senseRadius = expressTrait(self.genome.senseRadius);

  // Creatures within sense radius — one bounded spatial query (O(neighbors), not O(N)),
  // shared by the food/threat/mate percepts and the kin scan below, which all asked
  // the hash the identical question.
  const creatureNeighbors = snap.hash.queryWithin(self.x, self.y, senseRadius);

  const nearest = (predicate: (o: Creature) => boolean, allowPlants: boolean): Percept | null => {
    let best: Creature | Plant | Corpse | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    // What "nearest" ranks by: distance, or for food distance over how much of it this
    // diet digests, so a meat-eater is not led past carrion by the closer grass.
    let bestCost = Number.POSITIVE_INFINITY;
    const diet = expressTrait(self.genome.diet);
    let bestIsAgent = false;
    for (let i = 0; i < creatureNeighbors.length; i++) {
      const o = snap.byId.get(creatureNeighbors[i] as number);
      if (o === undefined || o.id === self.id) continue;
      const d = dist(self.x, self.y, o.x, o.y);
      if (d > senseRadius) continue;
      if (!predicate(o)) continue;
      const cost = allowPlants ? d / diet : d;
      if (cost < bestCost || (cost === bestCost && best !== null && o.id < best.id)) {
        best = o;
        bestCost = cost;
        bestD = d;
        bestIsAgent = true;
      }
    }
    // Plants (for food only) — bounded query over the plant hash.
    if (allowPlants && diet < 1) {
      const plantNeighbors = snap.plantHash.pointsWithin(self.x, self.y, senseRadius);
      for (let i = 0; i < plantNeighbors.length; i++) {
        const p = plantNeighbors[i] as Plant;
        const d = dist(self.x, self.y, p.x, p.y);
        if (d > senseRadius) continue;
        const cost = d / (1 - diet);
        if (cost < bestCost || (cost === bestCost && best !== null && p.id < best.id)) {
          best = p;
          bestCost = cost;
          bestD = d;
          bestIsAgent = false;
        }
      }
    }
    // Corpses (for food only) — the meat half of the diet axis. Without this scan the
    // food percept can never name a corpse, `tryEat`'s corpse branch is unreachable, and
    // a successful kill pays the killer NOTHING: 100% of the prey's energy routes
    // corpse→fertility→plants. A meat-eater (`diet > 0`) must be able to sense carrion,
    // exactly as a plant-eater (`diet < 1`) senses plants above.
    if (allowPlants && diet > 0) {
      const corpseNeighbors = snap.corpseHash.pointsWithin(self.x, self.y, senseRadius);
      for (let i = 0; i < corpseNeighbors.length; i++) {
        const co = corpseNeighbors[i] as Corpse;
        const d = dist(self.x, self.y, co.x, co.y);
        if (d > senseRadius) continue;
        const cost = d / diet;
        if (cost < bestCost || (cost === bestCost && best !== null && co.id < best.id)) {
          best = co;
          bestCost = cost;
          bestD = d;
          bestIsAgent = false;
        }
      }
    }
    if (best === null) return null;
    return {
      id: best.id,
      angle: relAngle(self, best.x, best.y),
      distance: Math.min(1, bestD / senseRadius),
      isAgent: bestIsAgent,
    };
  };

  const mateScarce = world.creatures.length < t.ALLEE_POP_THRESHOLD;
  const food = nearest((o) => classifyFood(self, o, t), true);
  const prey = nearest((o) => classifyFood(self, o, t), false);
  const threat = nearest((o) => isThreat(self, o, t), false);
  const mate = nearest((o) => isMate(self, o, t, mateScarce), false);

  const cellIdx = cellIndexOf(world.config, self.x, self.y);
  const localWater = Math.min(1, (world.fields.water[cellIdx] as number) / t.WATER_CELL_MAX);
  const mateReciprocal = mate !== null ? (snap.committedTargetById.get(mate.id) ?? null) : null;

  // Distance to the nearest mate at snapshot time (real units). `mateInReach` (0.6×
  // reach) tells the policy to settle *inside* reach so the pair doesn't oscillate at
  // the boundary; `mateInReachFull` (full reach) is what actually authorizes a birth,
  // evaluated against the snapshot so mating is order-independent (SPEC.md §Tick Loop
  // — decisions use the double-buffered prior state, no first-mover advantage).
  let mateInReach = false;
  let mateInReachFull = false;
  if (mate !== null) {
    // O(1) via the snapshot's id index (same object as a linear `find`), off the
    // O(N²) mate-sensing path that would otherwise dominate the hottest loop.
    const mateCreature = snap.byId.get(mate.id);
    if (mateCreature !== undefined) {
      const d = dist(self.x, self.y, mateCreature.x, mateCreature.y);
      mateInReach = d <= reach(self, t) * 0.6;
      mateInReachFull = d <= reach(self, t);
    }
  }

  const energyFrac = Math.min(1, self.energy / maxEnergy(self, t));
  const hydrationFrac = Math.min(1, self.hydration / maxHydration(self, t));

  const ctx: RuleContext = {
    selfId: self.id,
    energyFrac,
    hydrationFrac,
    localWater,
    nearestFood: food,
    nearestThreat: threat,
    nearestMate: mate,
    mateReciprocalTargetId: mateReciprocal,
    mateInReach,
    ruleState: self.ruleState,
  };

  // The 24-sensor umwelt (SPEC.md §Sensors — exact indices, polarities, normalizers;
  // Living World Phase 6B appended 3 terrain senses, Phase 7A 3 kin senses).
  // Distance sensors follow the pinned polarity: 0 = adjacent, 1 = at/beyond limit /
  // absent (a null percept reads 1.0, indistinguishable from "nothing there").
  const senses = new Float32Array(SENSORS);
  const maxLife = expressTrait(self.genome.maxLifespan);
  const light = world.fields.light[cellIdx] as number;
  const temp = world.fields.temperature[cellIdx] as number;
  const fertility = world.fields.fertility[cellIdx] as number;
  const scent = world.fields.scent[cellIdx] as number;
  const density = localDensity(snap.hash, self.x, self.y, t.DENSITY_RADIUS);
  senses[Sensor.Bias] = 1;
  senses[Sensor.OwnEnergy] = energyFrac;
  senses[Sensor.OwnHydration] = hydrationFrac;
  senses[Sensor.OwnAge] = maxLife > 0 ? Math.min(1, self.age / maxLife) : 1;
  senses[Sensor.OwnHealth] = Math.min(1, self.health / maxHealth(self, t));
  senses[Sensor.NearestFoodDistance] = food !== null ? food.distance : 1;
  senses[Sensor.NearestFoodAngle] = food !== null ? food.angle : 0;
  senses[Sensor.NearestThreatDistance] = threat !== null ? threat.distance : 1;
  senses[Sensor.NearestThreatAngle] = threat !== null ? threat.angle : 0;
  senses[Sensor.NearestMateDistance] = mate !== null ? mate.distance : 1;
  senses[Sensor.NearestMateAngle] = mate !== null ? mate.angle : 0;
  // Density normalizer: saturate at 2×REPRO_CROWD_LIMIT neighbors (a tunable referent,
  // not an undefined quantity — SPEC.md §Sensors "every 0..1 sensor has a named
  // referent"). `density` includes self, so subtract 1 for the neighbor count.
  senses[Sensor.LocalDensity] = Math.min(1, Math.max(0, density - 1) / (2 * t.REPRO_CROWD_LIMIT));
  senses[Sensor.LightLevel] = Math.min(1, light / t.LIGHT_SENSOR_MAX);
  // TEMP_MIN/MAX are clamped independently, so a slider can leave an empty span.
  const tempSpan = t.TEMP_MAX - t.TEMP_MIN;
  senses[Sensor.LocalTemperature] = tempSpan > 0 ? clampUnit((temp - t.TEMP_MIN) / tempSpan) : 0.5;
  senses[Sensor.LocalWater] = localWater;
  senses[Sensor.LocalFertility] = Math.min(1, fertility / t.FERTILITY_CELL_MAX);
  senses[Sensor.ScentValue] = Math.min(1, scent / t.SCENT_SENSOR_MAX);
  senses[Sensor.EdgeAngle] = edgeAngle(self, world.config, senseRadius);

  // Terrain senses (Living World, Phase 6B). Local biome normalized to 0..1, and the
  // direction of the nearest water cell in the creature's own frame (0,0 if none within
  // the search radius). Body-relative because a brain has no sense of its own heading, so
  // a compass direction would be unusable. Read-only functions of terrain + pose.
  senses[Sensor.LocalBiome] = (world.terrain.biome[cellIdx] as number) / 4;
  const [wdx, wdy] = nearestWaterDir(world, self.x, self.y);
  const toWater = bodyDirection(self, wdx, wdy);
  senses[Sensor.WaterAhead] = toWater.ahead;
  senses[Sensor.WaterSide] = toWater.side;

  // Kin senses (Society, Phase 7A). A same-lineage-root neighbor scan over the spatial
  // hash — deterministic (index order from `queryWithin`), read-only over
  // `world.lineageRoots` (looked up by id, never key-iterated). Mirrors the `nearest`
  // closure above and the `LocalDensity` normalizer.
  const selfRoot = world.lineageRoots[self.id] ?? self.id;
  let kinCount = 0;
  let nearestKin: Creature | null = null;
  let nearestKinD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < creatureNeighbors.length; i++) {
    const o = snap.byId.get(creatureNeighbors[i] as number);
    if (o === undefined || o.id === self.id) continue;
    if ((world.lineageRoots[o.id] ?? o.id) !== selfRoot) continue;
    const d = dist(self.x, self.y, o.x, o.y);
    if (d > senseRadius) continue;
    kinCount++;
    if (d < nearestKinD || (d === nearestKinD && nearestKin !== null && o.id < nearestKin.id)) {
      nearestKin = o;
      nearestKinD = d;
    }
  }
  if (nearestKin !== null) {
    const toKin = bodyDirection(self, nearestKin.x - self.x, nearestKin.y - self.y);
    senses[Sensor.KinAhead] = toKin.ahead;
    senses[Sensor.KinSide] = toKin.side;
  }
  senses[Sensor.KinDensity] = Math.min(1, kinCount / (2 * t.REPRO_CROWD_LIMIT));

  return { ctx, food, mate, threat, prey, mateInReachFull, senses };
}

/**
 * Unit vector from `(x,y)` toward the center of the nearest Water-biome cell within a
 * bounded ring search, or `[0,0]` if none is found. Deterministic and index-based
 * (expanding square rings around the creature's cell), so it never iterates a Set or
 * depends on insertion order.
 */
export function nearestWaterDir(world: World, x: number, y: number): [number, number] {
  const { gridCols: cols, gridRows: rows, worldWidth: ww, worldHeight: wh } = world.config;
  const cw = ww / cols;
  const ch = wh / rows;
  const c0 = Math.min(cols - 1, Math.max(0, Math.floor((x / ww) * cols)));
  const r0 = Math.min(rows - 1, Math.max(0, Math.floor((y / wh) * rows)));
  const MAX_RING = 8; // bounded search — a local sense, not a global oracle
  let bestX = 0;
  let bestY = 0;
  let bestD = Number.POSITIVE_INFINITY;
  for (let ring = 0; ring <= MAX_RING; ring++) {
    // A ring is square, so its corners are farther than the next ring's sides: keep
    // scanning until no cell centre further out could be closer than the best so far.
    if ((ring - 0.5) * Math.min(cw, ch) > bestD) break;
    for (let dr = -ring; dr <= ring; dr++) {
      const rr = r0 + dr;
      if (rr < 0 || rr >= rows) continue;
      for (let dc = -ring; dc <= ring; dc++) {
        // Only the ring perimeter (skip the interior already scanned).
        if (ring > 0 && Math.abs(dr) !== ring && Math.abs(dc) !== ring) continue;
        const cc = c0 + dc;
        if (cc < 0 || cc >= cols) continue;
        if (world.terrain.biome[rr * cols + cc] !== Biome.Water) continue;
        const ddx = (cc + 0.5) * cw - x;
        const ddy = (rr + 0.5) * ch - y;
        const d = fm.hypot(ddx, ddy);
        if (d < bestD) {
          bestX = ddx;
          bestY = ddy;
          bestD = d;
        }
      }
    }
  }
  return bestD > 0 && bestD < Number.POSITIVE_INFINITY ? [bestX / bestD, bestY / bestD] : [0, 0];
}

function cellIndexOf(config: Config, x: number, y: number): number {
  const col = Math.min(
    config.gridCols - 1,
    Math.max(0, Math.floor((x / config.worldWidth) * config.gridCols)),
  );
  const row = Math.min(
    config.gridRows - 1,
    Math.max(0, Math.floor((y / config.worldHeight) * config.gridRows)),
  );
  return row * config.gridCols + col;
}

// ── Seeded shuffle (resolve-shuffle stream) ──────────────────────────────────

function shuffledIndices(n: number, rngNext: () => number): number[] {
  const idx = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rngNext() * (i + 1));
    const tmp = idx[i] as number;
    idx[i] = idx[j] as number;
    idx[j] = tmp;
  }
  return idx;
}

// ── Patchbay action decoder ──────────────────────────────────────────────────

/**
 * Decode a patchbay `actions` vector (8 floats, each already in the activation's
 * `[−1,1]` range) into the same `Intents` the rule policy emits, so the downstream
 * resolve path is identical for both brains (SPEC.md §Actions).
 *
 *   - `turn` / `accelerate` (outputs 0/1) pass through as signed scalars. The
 *     clamp-then-scale-by-metabolism happens in `applyCreature` (SPEC.md §Actions
 *     "Output-clamp-then-scale ordering"); `accelerate ≤ 0` there means brake/rest,
 *     so a negative neural output is a valid "hold" — no separate rest output.
 *   - Gated actions (2–5) fire when their output exceeds the reserved per-action
 *     threshold tunable (`EAT_THRESHOLD` … `MATE_THRESHOLD`).
 *   - `emit` (6) fires above `EMIT_THRESHOLD`; `nest` (7) above `NEST_THRESHOLD`.
 *
 * Targets (which food/mate/threat) still come from the perceived percepts in the
 * `PlannedAction`, exactly as under the rule policy — the brain chooses *whether*
 * to eat/attack/mate, the sensors choose the nearest valid target.
 */
function decodeActions(actions: Float32Array, t: Config["tunables"]): Intents {
  return {
    turn: actions[Action.Turn] as number,
    accelerate: actions[Action.Accelerate] as number,
    eat: (actions[Action.Eat] as number) > t.EAT_THRESHOLD,
    drink: (actions[Action.Drink] as number) > t.DRINK_THRESHOLD,
    attack: (actions[Action.Attack] as number) > t.ATTACK_THRESHOLD,
    mate: (actions[Action.Mate] as number) > t.MATE_THRESHOLD,
    emit: (actions[Action.EmitScent] as number) > t.EMIT_THRESHOLD,
    nest: (actions[Action.Nest] as number) > t.NEST_THRESHOLD,
  };
}

/**
 * Run the active brain for one creature: the rule policy (Phases 0–3) or the
 * patchbay forward pass (Phase 4), selected by `world.config.brainKind`. For the
 * patchbay, derives-and-caches the expressed brain on `creature.derived`, runs the
 * forward pass against `creature.hidden` (previous tick's recurrent state), writes
 * the new hidden vector back, and decodes the action vector into intents.
 *
 * The `derived` cache is lazily populated once per creature and persists for its
 * life (its homologs never change after birth — mutation applies only to newborns).
 * God-power brain edits invalidate it by setting `creature.derived = undefined`
 * (worker/commands.ts), forcing a re-derive here.
 */
function runBrain(world: World, self: Creature, ctx: RuleContext, senses: Float32Array): Intents {
  if (world.config.brainKind === "rule") {
    return ruleThink(ctx);
  }
  // Patchbay: derive-once-and-cache, then forward pass with recurrent memory. The
  // hidden-neuron count is world-creation geometry (config.hidden), not a constant, so
  // the enlargement experiment (Task 4.4) can run HIDDEN=20 fresh worlds.
  if (self.derived === undefined) self.derived = derive(self.genome);
  const { actions, hidden } = patchbayThinkCached(
    self.derived,
    senses,
    self.hidden,
    world.config.hidden,
  );
  self.hidden = hidden; // recurrent state for next tick (serialized runtime state)
  return decodeActions(actions, world.config.tunables);
}

// ── The tick ─────────────────────────────────────────────────────────────────

interface PlannedAction {
  creature: Creature;
  intents: Intents;
  foodId: number | null;
  mateId: number | null;
  threatId: number | null;
  preyId: number | null;
  /** Whether the mate was within reach at snapshot time (decisions are snapshot-based). */
  mateInReach: boolean;
}

export function tick(world: World): void {
  const t = world.config.tunables;
  const reservoir = fieldCompartment(world, "solarReservoir");
  const snap = snapshot(world);

  // 1–3. Sense + Think + Act: gather intents against the immutable snapshot.
  const planned: PlannedAction[] = [];
  for (let i = 0; i < world.creatures.length; i++) {
    const c = world.creatures[i] as Creature;
    const { ctx, food, mate, threat, prey, mateInReachFull, senses } = senseContext(c, snap, world);
    // Active brain: rule policy (Phases 0–3) or patchbay forward pass (Phase 4),
    // selected by config.brainKind. The patchbay writes c.hidden back for recurrence.
    const intents = runBrain(world, c, ctx, senses);
    planned.push({
      creature: c,
      intents,
      foodId: food?.id ?? null,
      mateId: mate?.id ?? null,
      threatId: threat?.id ?? null,
      preyId: prey?.id ?? null,
      mateInReach: mateInReachFull,
    });
  }

  // 4.1 Agent actions in resolve-shuffle order, creature-major.
  const order = shuffledIndices(planned.length, () => world.rng["resolve-shuffle"].next());
  const byId = new Map<number, Creature>();
  for (let i = 0; i < world.creatures.length; i++) {
    const c = world.creatures[i] as Creature;
    byId.set(c.id, c);
  }

  for (let oi = 0; oi < order.length; oi++) {
    const plan = planned[order[oi] as number] as PlannedAction;
    const c = plan.creature;
    if (c.energy <= 0 || c.hydration <= 0 || c.health <= 0) continue; // already doomed
    applyCreature(world, c, plan, byId, reservoir, t, snap);
  }

  // 4.1b Update each creature's trailing action-fire histogram (behaviorNovelty
  // accumulator, plan Task 1.1/1.2). Index-order over `planned` — decay is a
  // per-creature commutative op so order is deterministic; newborns from this tick
  // are absent here and start updating next tick from their zero window. This writes
  // per-creature state but is NEVER read back into think(), so it does not enter the
  // determinism-critical path.
  for (let pi = 0; pi < planned.length; pi++) {
    const plan = planned[pi] as PlannedAction;
    updateActionWindow(plan.creature, plan.intents, t);
  }

  // 4.2 Removals in ascending-id order (with the Allee low-density starvation rescue).
  resolveRemovals(world, reservoir, t);

  // 4.2b Hunters may wander into a world that has none.
  arriveHunters(world);

  // 4.3 Plant updates in ascending plant-id order.
  resolvePlants(world, reservoir);

  // 4.4 Field updates, fixed order.
  resolveFields(world, reservoir);

  // 4.5 Nest decay (Society, Phase 7A) — nests fade unless reinforced.
  resolveNests(world, t);

  world.tick++;

  // 4.6 Terrarium influence accrual (SPEC §Terrarium). Keyed off the tick
  // counter rather than a per-tick fraction so the budget is an exact integer at every
  // tick — a float accumulator would make the value depend on how the ticks were batched,
  // and offline catch-up batches them differently from live play. Nothing else in the sim
  // reads `influence`; the worker spends it.
  if (world.influence < INFLUENCE_MAX && world.tick % INFLUENCE_REFILL_TICKS === 0) {
    world.influence++;
  }
}

/**
 * Decay all nests by NEST_DECAY and drop any that reach zero strength. Mirrors the
 * codebase's filter-reassign removal convention (`world.creatures = survivors`), NOT a
 * swap/pop. A pure counter — no ledger touched. Index order is deterministic.
 */
function resolveNests(world: World, t: Config["tunables"]): void {
  if (world.nests.length === 0) return;
  const survivors: Nest[] = [];
  for (let i = 0; i < world.nests.length; i++) {
    const n = world.nests[i] as Nest;
    n.strength -= t.NEST_DECAY;
    if (n.strength > 0) survivors.push(n);
  }
  world.nests = survivors;
}

// ── 4.1b behaviorNovelty accumulator ─────────────────────────────────────────

/**
 * Decay a creature's action-fire histogram one tick and add this tick's fires
 * (plan Task 1.1). Exponential-decay realization of a trailing `NOVELTY_WINDOW`:
 * every slot × `(1 − 1/NOVELTY_WINDOW)`, then a fired action's slot += 1. Fire
 * predicates: the 6 gated actions fire when their gate fired (the intent); the 2
 * continuous outputs fire when `|output| > NOVELTY_ACT_EPS`. Pure per-creature
 * mutation of `actionWindow`; the result is read only by `stats.ts`, never `think()`.
 */
function updateActionWindow(c: Creature, intents: Intents, t: Config["tunables"]): void {
  const w = c.actionWindow;
  const decay = 1 - 1 / t.NOVELTY_WINDOW;
  for (let k = 0; k < w.length; k++) w[k] = (w[k] as number) * decay;
  const eps = t.NOVELTY_ACT_EPS;
  if (Math.abs(intents.turn) > eps) w[Action.Turn] = (w[Action.Turn] as number) + 1;
  if (Math.abs(intents.accelerate) > eps) {
    w[Action.Accelerate] = (w[Action.Accelerate] as number) + 1;
  }
  if (intents.eat) w[Action.Eat] = (w[Action.Eat] as number) + 1;
  if (intents.drink) w[Action.Drink] = (w[Action.Drink] as number) + 1;
  if (intents.attack) w[Action.Attack] = (w[Action.Attack] as number) + 1;
  if (intents.mate) w[Action.Mate] = (w[Action.Mate] as number) + 1;
  if (intents.emit) w[Action.EmitScent] = (w[Action.EmitScent] as number) + 1;
  // Nest (Society, Phase 7A) was added to `Intents` and to `ACTIONS` but never recorded
  // here, so the histogram had a permanently-zero slot: `behaviorNovelty` could not see
  // nesting at all, and a lineage that discovered home-building scored as doing nothing
  // new. Same decay/increment contract as every other slot.
  if (intents.nest) w[Action.Nest] = (w[Action.Nest] as number) + 1;
}

// ── 4.1 helpers ──────────────────────────────────────────────────────────────

function applyCreature(
  world: World,
  c: Creature,
  plan: PlannedAction,
  byId: Map<number, Creature>,
  reservoir: Compartment,
  t: Config["tunables"],
  snap: Snapshot,
): void {
  const cEnergy = fieldCompartment(c, "energy");
  const size = expressTrait(c.genome.size);
  const metabolism = expressTrait(c.genome.metabolism);

  // Baseline metabolic cost → reservoir (heat). Scaled by size & metabolism.
  // Coefficient keeps the drain small relative to energy stores so creatures have a
  // runway to find food (Phase-0 provisional; Phase 1 sweeps it).
  // Society (Phase 7A): sheltering on a same-lineage nest scales the OUTBOUND drain by
  // NEST_SHELTER_METAB_MULT (<1) — a pure rate modulator that mints nothing (the creature
  // simply keeps more of its own energy), so the closed ledger is untouched.
  const sheltered = onSameLineageNest(world, c, t);
  const shelterMult = sheltered ? t.NEST_SHELTER_METAB_MULT : 1;
  const baseline = toQuantum((1 + size * metabolism * t.METABOLIC_COST_COEF) * shelterMult);
  transferUpTo(cEnergy, reservoir, baseline);

  // Cold-temperature metabolic surcharge (Phase 5C.1) → reservoir (heat). Below
  // TEMP_COMFORT, a creature pays extra INVERSELY to size (small bodies lose heat faster),
  // so cold cells select for larger size and (via the night drop) diurnal/circadian
  // adaptation — a real heritable pressure with no new gene. Conserved: creature energy →
  // solarReservoir, quantized. Temperature is read from the (deterministic) field.
  const localTemp = world.fields.temperature[cellIndexOf(world.config, c.x, c.y)] as number;
  const coldDeficit = t.TEMP_COMFORT - localTemp;
  if (coldDeficit > 0 && size > 0) {
    const surcharge = toQuantum((coldDeficit * t.TEMP_COLD_COEF) / size);
    if (surcharge > 0) transferUpTo(cEnergy, reservoir, surcharge);
  }

  // Density surcharge (crowding) → reservoir. Reuses the snapshot hash (start-of-tick
  // positions — consistent with double-buffering) instead of rebuilding per creature.
  const density = localDensity(snap.hash, c.x, c.y, t.DENSITY_RADIUS);
  if (density > 1) transferUpTo(cEnergy, reservoir, toQuantum((density - 1) * 0.5));

  // Senescence: cost rises near maxLifespan.
  const lifespan = expressTrait(c.genome.maxLifespan);
  if (c.age > lifespan * 0.5) {
    transferUpTo(cEnergy, reservoir, toQuantum((c.age / lifespan) * metabolism));
  }

  // Movement (turn + accelerate) with cost ∝ speed².
  const mass = 1 + t.K_SIZE * size + t.K_ARMOR * expressTrait(c.genome.armor);
  const appliedTurn = clampSigned(plan.intents.turn) * t.MAX_TURN_RATE * metabolism;
  c.heading = wrapAngle(c.heading + appliedTurn);
  const appliedAccel = (clampUnit(plan.intents.accelerate) * (t.MAX_ACCEL * metabolism)) / mass;
  const speed = expressTrait(c.genome.speed);
  if (plan.intents.accelerate <= 0) {
    // Braking/holding: strongly damp residual velocity so a "hold" creature stops
    // quickly (otherwise it drifts/overshoots a rendezvous it just reached).
    c.vx *= 0.2;
    c.vy *= 0.2;
  }
  c.vx += fm.cos(c.heading) * appliedAccel;
  c.vy += fm.sin(c.heading) * appliedAccel;
  // Cap velocity to speed gene.
  const v = fm.hypot(c.vx, c.vy);
  if (v > speed && v > 0) {
    c.vx = (c.vx / v) * speed;
    c.vy = (c.vy / v) * speed;
  }
  // Terrain impedes movement by biome (rock slow, water near-impassable): scale the
  // step by the creature's current cell. This affects POSITION only — no ledger touched.
  const moveMul = moveCostMultiplier(
    world.terrain.biome[cellIndexOf(world.config, c.x, c.y)] as number,
  );
  // Boundaries clamp position, but a clamped axis must also have its velocity
  // zeroed — otherwise a creature driving into a wall stays pinned there with an
  // out-of-bounds velocity vector forever (two walls = a permanent corner trap).
  const nextX = c.x + c.vx * moveMul;
  const nextY = c.y + c.vy * moveMul;
  c.x = clamp(nextX, 0, world.config.worldWidth);
  c.y = clamp(nextY, 0, world.config.worldHeight);
  if (c.x !== nextX) c.vx = 0;
  if (c.y !== nextY) c.vy = 0;
  if (appliedAccel !== 0) {
    transferUpTo(cEnergy, reservoir, toQuantum(speed * speed * t.MOVEMENT_COST_COEF + 1));
  }

  // Healing (only above energy threshold; paid in energy → reservoir).
  const mh = maxHealth(c, t);
  if (c.energy > t.HEAL_ENERGY_THRESHOLD && c.health < mh) {
    const healPts = Math.min(t.HEAL_RATE, mh - c.health);
    const cost = toQuantum(healPts * t.HEAL_COST);
    if (cost <= c.energy) {
      c.health += healPts;
      transfer(cEnergy, reservoir, cost);
    }
  }

  // Drink: water cell → hydration.
  if (plan.intents.drink) {
    const cellIdx = cellIndexOf(world.config, c.x, c.y);
    const want = toQuantum(maxHydration(c, t) - c.hydration);
    if (want > 0) {
      transferUpTo(
        cellCompartment(world.fields.water, cellIdx),
        fieldCompartment(c, "hydration"),
        want,
      );
    }
  }

  // Eat: nearest food in reach (plant or corpse), diet-scaled; remainder → fertility.
  if (plan.intents.eat && plan.foodId !== null) {
    tryEat(world, c, plan.foodId, t, snap);
  }

  // Attack: contest against the nearest prey if in reach. Not `foodId`: a
  // plant is nearly always closer than the prey, and would leave the strike with no target.
  if (plan.intents.attack && plan.preyId !== null) {
    tryAttack(world, c, plan.preyId, byId, reservoir, t);
  }

  // Mate: reproduce with the committed mate if in reach (snapshot) + both thresholds.
  if (plan.intents.mate && plan.mateId !== null && plan.mateInReach) {
    tryMate(world, c, plan.mateId, byId, t, snap);
  }

  // Emit scent into the local cell.
  if (plan.intents.emit) {
    const cellIdx = cellIndexOf(world.config, c.x, c.y);
    world.fields.scent[cellIdx] = (world.fields.scent[cellIdx] as number) + t.EMIT_INTENSITY;
  }

  // Nest: build/claim/reinforce a home for the creature's lineage (Society, Phase 7A).
  if (plan.intents.nest) {
    tryNest(world, c, reservoir, t);
  }
}

/**
 * Whether `c` is within `NEST_CLAIM_RADIUS` of a nest owned by its own lineage root.
 * Index-based scan over `world.nests` (no Set/key iteration); reads `world.lineageRoots`
 * by id. Used both for the shelter rate-modifier and to reinforce-vs-create in `tryNest`.
 */
function onSameLineageNest(world: World, c: Creature, t: Config["tunables"]): boolean {
  const root = world.lineageRoots[c.id] ?? c.id;
  const r = t.NEST_CLAIM_RADIUS;
  for (let i = 0; i < world.nests.length; i++) {
    const n = world.nests[i] as Nest;
    if (n.lineage !== root) continue;
    if (dist(c.x, c.y, n.x, n.y) <= r) return true;
  }
  return false;
}

/**
 * Build, claim, or reinforce a nest. If a same-lineage nest is within NEST_CLAIM_RADIUS,
 * reinforce it (strength up to NEST_MAX_STRENGTH); else create a new one (up to NEST_CAP).
 * A small energy cost is paid creature→reservoir so building is not free. Deterministic:
 * index-based scan, ties resolve to the first in-range nest.
 */
function tryNest(world: World, c: Creature, reservoir: Compartment, t: Config["tunables"]): void {
  const root = world.lineageRoots[c.id] ?? c.id;
  const r = t.NEST_CLAIM_RADIUS;
  let target: Nest | null = null;
  for (let i = 0; i < world.nests.length; i++) {
    const n = world.nests[i] as Nest;
    if (n.lineage !== root) continue;
    if (dist(c.x, c.y, n.x, n.y) <= r) {
      target = n;
      break;
    }
  }
  if (target === null && world.nests.length >= t.NEST_CAP) return; // at the memory ceiling
  // Pay the build cost (creature energy → reservoir). Mirrors the attack-cost transfer.
  transferUpTo(fieldCompartment(c, "energy"), reservoir, toQuantum(t.NEST_COST));
  if (target !== null) {
    target.strength = Math.min(t.NEST_MAX_STRENGTH, target.strength + t.NEST_REINFORCE);
  } else {
    world.nests.push({
      id: world.nextId++,
      x: c.x,
      y: c.y,
      lineage: root,
      strength: t.NEST_REINFORCE,
    });
    // Position rides along (rounded to whole world units) so the narrator can name
    // *where* a home appeared without re-finding the nest, which may have decayed by the
    // time the feed is built. Readers must tolerate the older 2-field `nest:<root>` form
    // still present in saved logs — `eventLog` is serialized, and the string is the
    // schema. Kept integer-rounded to bound the entry size in the `MAX_EVENT_LOG` ring.
    pushEvent(world, `nest:${root}:${Math.round(c.x)}:${Math.round(c.y)}`);
  }
}

function tryEat(
  world: World,
  c: Creature,
  foodId: number,
  t: Config["tunables"],
  snap: Snapshot,
): void {
  const r = reach(c, t);
  const diet = expressTrait(c.genome.diet);
  const digest = expressTrait(c.genome.digestionEfficiency);

  // Plant? A binary search rather than a linear scan of `world.plants` (tens of
  // thousands, once per eater per tick). Plants and corpses are only added/removed in
  // the resolve phases AFTER every creature has acted, so the snapshot's sortedness
  // still describes these arrays here.
  const p = findById(world.plants, foodId, snap.plantsSorted);
  if (p !== undefined) {
    if (dist(c.x, c.y, p.x, p.y) > r) return;
    const toughness = expressTrait(p.genome.toughness);
    const released = toQuantum(p.energy * (1 - toughness));
    if (released <= 0) return;
    const captured = toQuantum(released * (1 - diet) * digest);
    const cell = cellIndexOf(world.config, p.x, p.y);
    // Move captured → creature; remainder of released → fertility. Withheld stays.
    transfer(fieldCompartment(p, "energy"), fieldCompartment(c, "energy"), captured);
    transfer(
      fieldCompartment(p, "energy"),
      cellCompartment(world.fields.fertility, cell),
      released - captured,
    );
    return;
  }
  // Corpse?
  const corpse = findById(world.corpses, foodId, snap.corpsesSorted);
  if (corpse !== undefined) {
    if (dist(c.x, c.y, corpse.x, corpse.y) > r) return;
    // Capture the diet-scaled fraction; the uncaptured remainder stays in the
    // corpse compartment (conservative — it decays to fertility over later ticks).
    const captured = toQuantum(corpse.energy * diet * digest);
    transferUpTo(fieldCompartment(corpse, "energy"), fieldCompartment(c, "energy"), captured);
    return;
  }
}

function tryAttack(
  world: World,
  attacker: Creature,
  targetId: number,
  byId: Map<number, Creature>,
  reservoir: Compartment,
  t: Config["tunables"],
): void {
  const target = byId.get(targetId);
  if (target === undefined || target.id === attacker.id) return;
  if (target.health <= 0) return;
  if (dist(attacker.x, attacker.y, target.x, target.y) > reach(attacker, t)) return;

  const power = attackPower(attacker);
  const resist = defenseScale(target);

  // Attack cost → reservoir (a failed attack is not free).
  transferUpTo(fieldCompartment(attacker, "energy"), reservoir, toQuantum(2));

  // Escape check (resolve stream).
  const offHeading = Math.abs(relAngle(attacker, target.x, target.y));
  const pEscape = sigmoid(
    t.K_SPEED * (expressTrait(target.genome.speed) - expressTrait(attacker.genome.speed)) +
      t.K_ANGLE * offHeading,
  );
  if (world.rng.resolve.next() < pEscape) return; // escaped

  // Contest.
  const pWin = power / (power + resist);
  if (world.rng.resolve.next() < pWin) {
    // Attacker wins: deal damage (may be lethal → corpse path at removals). `power` is a
    // unitless contest strength (it sets `pWin` above); `ATTACK_DAMAGE_COEF` converts it
    // into health units — see the constant for why the two must not be the same number.
    const damage = toQuantum(power * t.ATTACK_DAMAGE_COEF);
    target.health -= damage;
    // The bite is a meal: the share of the prey's body it tore off, as far as this diet
    // digests it. Paid only at the kill, a hunt starves newborn hunters before it ends.
    const torn = Math.min(1, damage / maxHealth(target, t));
    const digested =
      expressTrait(attacker.genome.diet) * expressTrait(attacker.genome.digestionEfficiency);
    transferUpTo(
      fieldCompartment(target, "energy"),
      fieldCompartment(attacker, "energy"),
      toQuantum(target.energy * torn * digested),
    );
    if (target.health < 0) target.health = 0;
    if (target.health === 0) {
      // Position rides along so the renderer can flash where the kill happened; by the
      // time a frame is built the creature is gone and the site is unrecoverable. Same
      // tolerated-older-form contract as the nest event (`eventLog` is serialized).
      pushEvent(world, `kill:${target.id}:${Math.round(target.x)}:${Math.round(target.y)}`);
    }
  } else {
    // Defender wins: counter-damage scaled by toxicity/armor.
    const counter = toQuantum(
      expressTrait(target.genome.toxicity) + expressTrait(target.genome.armor),
    );
    attacker.health -= counter;
    if (attacker.health < 0) attacker.health = 0;
  }
}

function tryMate(
  world: World,
  a: Creature,
  mateId: number,
  byId: Map<number, Creature>,
  t: Config["tunables"],
  snap: Snapshot,
): void {
  const b = byId.get(mateId);
  if (b === undefined || b.id === a.id) return;
  // Hard population ceiling (memory/CPU bound) — absolute, no RNG.
  if (world.creatures.length >= t.CREATURE_CAP) return;
  // Reach was validated against the snapshot (plan.mateInReach) so mating is
  // order-independent; no live-distance recheck here (it would reintroduce the
  // mid-tick overshoot/first-mover sensitivity).
  // Both must be above their mating threshold.
  if (a.energy <= expressTrait(a.genome.matingThreshold)) return;
  if (b.energy <= expressTrait(b.genome.matingThreshold)) return;
  // Gate the partner's health the same way the initiator is gated (at ~L498, before
  // `applyCreature` runs). A partner killed EARLIER in this resolve-shuffle (its health
  // reduced to 0 by an attack processed before this pair) is still in `byId` — removals
  // run later, in step 4.2. Attacks cut health, not energy, so `b.energy` can still clear
  // the threshold above; without this check a creature that is already dead this tick
  // could sire offspring (energy is conserved either way, but the semantics are wrong and
  // asymmetric with the initiator's own health gate).
  if (b.health <= 0) return;
  // Deterministic single-birth: only the LOWER-id parent initiates, so the pair
  // produces one child regardless of processing order. Placed BEFORE the stochastic
  // brake so exactly one initiator per pair draws from the `mating` stream (RNG
  // consumption stays a clean function of the birth attempt, not of processing order).
  if (a.id > b.id) return;

  // Graduated density-dependent reproduction brake (SPEC.md §World-Health — density-
  // dependent effects are the primary in-scope stabilizer). A HARD cliff at the food
  // carrying capacity is fragile: births≈deaths pinned at the cap, then a transient
  // death excess death-spirals to extinction (diagnosed empirically). Two smooth
  // brakes instead:
  //   1. global soft brake — above CREATURE_CAP×REPRO_SOFT_FRAC, suppress a birth with
  //      probability rising to 1 at the cap (smooth negative feedback → oscillation).
  //   2. local-crowding brake — suppress when the initiator's neighborhood is dense, so
  //      dense demes stop breeding before sparse ones (refuges → speciation).
  // Draws use the deterministic `mating` stream; only the lower-id initiator reaches
  // here, so consumption is deterministic.
  const pop = world.creatures.length;
  const soft = t.CREATURE_CAP * t.REPRO_SOFT_FRAC;
  if (pop > soft) {
    const suppress = (pop - soft) / (t.CREATURE_CAP - soft);
    if (world.rng.mating.next() < suppress) return;
  }
  const localCrowd = localDensity(snap.hash, a.x, a.y, t.DENSITY_RADIUS) - 1;
  if (localCrowd > t.REPRO_CROWD_LIMIT) {
    const crowdSuppress = Math.min(1, (localCrowd - t.REPRO_CROWD_LIMIT) / t.REPRO_CROWD_LIMIT);
    if (world.rng.mating.next() < crowdSuppress) return;
  }

  const invA = toQuantum(expressTrait(a.genome.offspringInvestment));
  const invB = toQuantum(expressTrait(b.genome.offspringInvestment));
  if (invA > a.energy || invB > b.energy) return; // can't afford (energy)
  // Note: no hydration gate is needed here. A child born at hydration 0 would die the
  // same tick in `resolveRemovals`, but that is UNREACHABLE, given TWO premises:
  //   (1) the initiator `a` always has `hydration >= 1` — creatures with `hydration <= 0`
  //       are skipped before `applyCreature` ever calls `tryMate` (see tick.ts ~L416); and
  //   (2) `offspringInvestment ∈ [1, 500]` (genetics.ts, clamped on every mutation), so
  //       `invA >= 1` ⇒ `toQuantum(invA * 0.5) >= 1`.
  // Together: `waterA = min(toQuantum(invA*0.5), a.hydration) >= 1`, so the child always
  // seeds with positive hydration even when the co-parent `b` is fully dehydrated (waterB
  // may be 0). Gating on `b`'s hydration here would instead wrongly refuse a viable birth
  // that `a`'s water can fund. If premise (2) ever changes (a lower investment floor), the
  // child could round to hydration 0 and this reasoning must be revisited.

  const childGenome = crossover(a.genome, b.genome, world.rng.mating);
  mutate(childGenome, world.rng.mutation, t);

  const child: Creature = {
    id: world.nextId++,
    parentId: a.id,
    x: clamp((a.x + b.x) / 2, 0, world.config.worldWidth),
    y: clamp((a.y + b.y) / 2, 0, world.config.worldHeight),
    heading: a.heading,
    vx: 0,
    vy: 0,
    energy: 0,
    hydration: 0,
    health: 0,
    age: 0,
    genome: childGenome,
    hidden: new Float32Array(world.config.hidden),
    ruleState: { mode: "wander", targetId: -1, targetKind: "none", committedTicks: 0 },
    // Length ACTIONS (Action.Nest + 1 = 8) — the SAME size as founders (world.ts),
    // spawns (commands.ts), and a deserialized creature (serialize.ts). A shorter
    // window here (e.g. EmitScent+1 = 7) makes a newborn's `actionWindow` a different
    // length from everyone else's, which `behaviorNovelty` (stats.ts) then compares
    // across creatures: `normalizeHistogram` yields different uniform values (1/7 vs
    // 1/8) for otherwise-identical no-fire creatures, and a length mismatch in
    // `jensenShannon` reads past the shorter array. Keep every creature's window one
    // fixed length.
    actionWindow: new Float32Array(Action.Nest + 1),
  };
  // Born at full health for its OWN body — not the parent's, which a small child of a
  // large, armored parent would otherwise start above its own ceiling.
  child.health = maxHealth(child, t);
  // Energy transferred from BOTH parents; water likewise (mirror). Never minted.
  transfer(fieldCompartment(a, "energy"), fieldCompartment(child, "energy"), invA);
  transfer(fieldCompartment(b, "energy"), fieldCompartment(child, "energy"), invB);
  const waterA = Math.min(toQuantum(invA * 0.5), a.hydration);
  const waterB = Math.min(toQuantum(invB * 0.5), b.hydration);
  transfer(fieldCompartment(a, "hydration"), fieldCompartment(child, "hydration"), waterA);
  transfer(fieldCompartment(b, "hydration"), fieldCompartment(child, "hydration"), waterB);

  world.creatures.push(child);
  world.creatureIds.push(child.id);
  byId.set(child.id, child);
  // Inherit the parent's founder-lineage root (Phase 5A.3) — the initiating parent `a`.
  registerLineage(world, child.id, a.id);
  pushEvent(world, `birth:${child.id}:${Math.round(child.x)}:${Math.round(child.y)}`);
}

// ── 4.2 Removals (ascending id) ──────────────────────────────────────────────

function resolveRemovals(world: World, reservoir: Compartment, t: Config["tunables"]): void {
  // Allee low-density starvation rescue (SPEC.md §World-Health — density-dependent
  // effects). Energetic analysis: light (primary production) vastly exceeds consumption,
  // so the collapse is a *spatial* overshoot (herbivores clump → strip local plants →
  // synchronized mass-starvation), not a global resource shortage. Below the threshold,
  // an otherwise-viable creature (hydrated, healthy, not aged out) whose energy hit zero
  // gets a survival ration drawn from the reservoir (a named compartment — energy
  // conserved, never minted). Combined with a gentle reproduction throttle (which keeps
  // the population near a healthy plateau), this floor lets the rare deep fluctuation
  // recover instead of cascading to extinction. Only starvation, only when already low.
  if (world.creatures.length < t.ALLEE_POP_THRESHOLD) {
    // Rescue tops a starving survivor up ABOVE its mating threshold, not just to bare
    // survival — otherwise the population clings to the floor unable to breed and a
    // later fluctuation finishes it (observed). Reaching the mating threshold lets the
    // sparse survivors reproduce and actively climb back out of the dip.
    for (let i = 0; i < world.creatures.length; i++) {
      const c = world.creatures[i] as Creature;
      if (
        c.energy <= 0 &&
        c.hydration > 0 &&
        c.health > 0 &&
        c.age < expressTrait(c.genome.maxLifespan)
      ) {
        const target = toQuantum(expressTrait(c.genome.matingThreshold) + t.MAX_ENERGY_BASE);
        transferUpTo(reservoir, fieldCompartment(c, "energy"), target);
      }
    }
  }

  const survivors: Creature[] = [];
  const dying: Creature[] = [];
  for (let i = 0; i < world.creatures.length; i++) {
    const c = world.creatures[i] as Creature;
    const dead =
      c.energy <= 0 ||
      c.hydration <= 0 ||
      c.health <= 0 ||
      c.age >= expressTrait(c.genome.maxLifespan);
    if (dead) dying.push(c);
    else survivors.push(c);
  }
  dying.sort((a, b) => a.id - b.id);
  for (let i = 0; i < dying.length; i++) {
    const c = dying[i] as Creature;
    // Energy → corpse; hydration → local water cell (in full, at death).
    const corpse: Corpse = { id: world.nextId++, x: c.x, y: c.y, energy: 0 };
    if (c.energy > 0)
      transfer(fieldCompartment(c, "energy"), fieldCompartment(corpse, "energy"), c.energy);
    if (c.hydration > 0) {
      const cell = cellIndexOf(world.config, c.x, c.y);
      transfer(
        fieldCompartment(c, "hydration"),
        cellCompartment(world.fields.water, cell),
        c.hydration,
      );
    }
    world.corpses.push(corpse);
  }
  world.creatures = survivors;
  world.creatureIds = survivors.map((c) => c.id);

  // Plant deaths (fully grazed or maxAge) → residual energy to fertility.
  const plantSurvivors: Plant[] = [];
  const plantDying: Plant[] = [];
  for (let i = 0; i < world.plants.length; i++) {
    const p = world.plants[i] as Plant;
    if (p.energy <= 0 || p.age >= expressTrait(p.genome.maxAge)) plantDying.push(p);
    else plantSurvivors.push(p);
  }
  plantDying.sort((a, b) => a.id - b.id);
  for (let i = 0; i < plantDying.length; i++) {
    const p = plantDying[i] as Plant;
    if (p.energy > 0) {
      const cell = cellIndexOf(world.config, p.x, p.y);
      transfer(
        fieldCompartment(p, "energy"),
        cellCompartment(world.fields.fertility, cell),
        p.energy,
      );
    }
  }
  world.plants = plantSurvivors;
}

// ── 4.3 Plant updates (ascending id) ─────────────────────────────────────────

function resolvePlants(world: World, _reservoir: Compartment): void {
  const t = world.config.tunables;
  // Plants are almost always already in id order (seeds are appended with fresh ids and
  // removals keep order); sort only a copy that isn't.
  const ordered = idsAscending(world.plants)
    ? world.plants
    : world.plants.slice().sort((a, b) => a.id - b.id);
  const plantCount = ordered.length;
  const plantCap = world.config.gridCols * world.config.gridRows * t.PLANT_CAP_PER_CELL;
  const newSeeds: Plant[] = [];
  const lightCell = new CellCursor(world.fields.light);
  const fertilityCell = new CellCursor(world.fields.fertility);
  const plantEnergy = new EnergyCursor(ordered[0] ?? { energy: 0 });
  for (let i = 0; i < plantCount; i++) {
    const p = ordered[i] as Plant;
    plantEnergy.target = p;
    p.age++;
    const cell = cellIndexOf(world.config, p.x, p.y);
    const light = world.fields.light[cell] as number;
    const fertility = world.fields.fertility[cell] as number;
    if (light > t.LIGHT_THRESHOLD && fertility > t.FERTILITY_THRESHOLD) {
      const maxSize = expressTrait(p.genome.maxSize);
      const headroom = Math.max(0, toQuantum(maxSize) - p.energy);
      // `PLANT_GROWTH_MAX` is a real-valued rate cap (a swept tunable), so quantize it
      // before it reaches the integer ledger — `transferUpTo` requires integer quanta.
      // Terrain modulates the growth RATE by biome (grassland lush, barren sparse,
      // rock/water barren): scale then re-quantize so the ledger stays integer. `headroom`
      // is already integer, so `grow` is the min of two integers — nothing is minted.
      const biomeGrowth = growthMultiplier(world.terrain.biome[cell] as number);
      const grow = Math.min(toQuantum(t.PLANT_GROWTH_MAX * biomeGrowth), headroom);
      if (grow > 0) {
        // Draw from light then fertility (headroom-limited); gain exactly equals draw.
        lightCell.index = cell;
        const fromLight = transferUpTo(lightCell, plantEnergy, grow);
        const remaining = grow - fromLight;
        if (remaining > 0) {
          fertilityCell.index = cell;
          transferUpTo(fertilityCell, plantEnergy, remaining);
        }
      }
    }
    // Seeding: if above reproductive size, spend energy to spawn one seed. Halt when
    // the plant population is already saturated (a soft carrying-capacity cap that
    // keeps the sim tractable and bounds monoculture; Phase-0 provisional).
    if (plantCount + newSeeds.length >= plantCap) continue;
    const seedCost = toQuantum(expressTrait(p.genome.seedInvestment));
    if (p.energy > seedCost * 2 && seedCost > 0) {
      const seedGenome = plantSeed(p.genome, world.rng.mutation, t);
      const disp = expressTrait(p.genome.dispersal);
      const sx = clamp(p.x + (world.rng.spawn.next() * 2 - 1) * disp, 0, world.config.worldWidth);
      const sy = clamp(p.y + (world.rng.spawn.next() * 2 - 1) * disp, 0, world.config.worldHeight);
      const seed: Plant = {
        id: world.nextId++,
        parentId: p.id,
        x: sx,
        y: sy,
        energy: 0,
        age: 0,
        genome: seedGenome,
      };
      transfer(plantEnergy, fieldCompartment(seed, "energy"), seedCost);
      newSeeds.push(seed);
    }
  }
  for (let i = 0; i < newSeeds.length; i++) world.plants.push(newSeeds[i] as Plant);
}

// ── 4.4 Field updates (fixed order) ──────────────────────────────────────────

function resolveFields(world: World, reservoir: Compartment): void {
  const t = world.config.tunables;
  const cells = world.config.gridCols * world.config.gridRows;

  // corpse decay → local fertility.
  const corpseSurvivors: Corpse[] = [];
  const orderedCorpses = world.corpses.slice().sort((a, b) => a.id - b.id);
  for (let i = 0; i < orderedCorpses.length; i++) {
    const corpse = orderedCorpses[i] as Corpse;
    if (corpse.energy > 0) {
      const decayed = Math.min(
        corpse.energy,
        Math.max(1, Math.floor(corpse.energy * t.CORPSE_DECAY_FRACTION)),
      );
      const cell = cellIndexOf(world.config, corpse.x, corpse.y);
      transfer(
        fieldCompartment(corpse, "energy"),
        cellCompartment(world.fields.fertility, cell),
        decayed,
      );
    }
    if (corpse.energy > 0) corpseSurvivors.push(corpse);
  }
  world.corpses = corpseSurvivors;

  spreadFertility(world);

  // hydration decay: each creature loses a fraction back to its local water cell.
  for (let i = 0; i < world.creatures.length; i++) {
    const c = world.creatures[i] as Creature;
    const loss = Math.min(c.hydration, Math.floor(c.hydration * t.HYDRATION_DECAY));
    if (loss > 0) {
      const cell = cellIndexOf(world.config, c.x, c.y);
      transfer(fieldCompartment(c, "hydration"), cellCompartment(world.fields.water, cell), loss);
    }
  }

  // Seasonal + day/night temperature (Phase 5C.1). A DETERMINISTIC pure function of
  // `world.tick` — a triangle-wave season (NOT `Math.sin`, which isn't bit-identical
  // cross-engine) plus a night drop. Temperature is a non-conserved modulator field, so
  // writing it never touches the ledger; it feeds sensor 13 and the cold surcharge.
  const temp = temperatureAt(world.tick, t);
  for (let i = 0; i < cells; i++) world.fields.temperature[i] = temp;

  // scent field decay (non-conserved modulator).
  for (let i = 0; i < cells; i++) {
    world.fields.scent[i] = (world.fields.scent[i] as number) * 0.9;
  }

  // solar → light influx (daytime only), distributed uniformly over cells.
  const dayPhase = (world.tick % t.TICKS_PER_DAY) / t.TICKS_PER_DAY;
  const isDay = dayPhase < 0.5;
  const lightCell = new CellCursor(world.fields.light);
  if (isDay) {
    const budget = Math.min(world.solarReservoir, cells * 4);
    const perCell = Math.floor(budget / cells);
    if (perCell > 0) {
      for (let i = 0; i < cells; i++) {
        lightCell.index = i;
        transfer(reservoir, lightCell, perCell);
      }
    }
  }

  // unabsorbed-light decay back to reservoir.
  for (let i = 0; i < cells; i++) {
    const cell = world.fields.light[i] as number;
    if (cell > 0) {
      const decayed = Math.min(cell, Math.max(1, Math.floor(cell * t.LIGHT_DECAY)));
      lightCell.index = i;
      transfer(lightCell, reservoir, decayed);
    }
  }

  // age creatures.
  for (let i = 0; i < world.creatures.length; i++) (world.creatures[i] as Creature).age++;
}

/**
 * Soil diffusion: each cell sends an equal share of `FERTILITY_SPREAD` to each in-bounds
 * neighbour. Shares are sized from the pre-pass field, so the result does not depend on
 * scan order, and four floored quarters can never overdraw the source.
 */
function spreadFertility(world: World): void {
  const { gridCols: cols, gridRows: rows, tunables: t } = world.config;
  const soil = world.fields.fertility;
  const before = soil.slice();
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const share = Math.floor(((before[i] as number) * t.FERTILITY_SPREAD) / 4);
      if (share === 0) continue;
      if (col > 0) transferCells(soil, i, i - 1, share);
      if (col < cols - 1) transferCells(soil, i, i + 1, share);
      if (row > 0) transferCells(soil, i, i - cols, share);
      if (row < rows - 1) transferCells(soil, i, i + cols, share);
    }
  }
}

// ── math helpers ─────────────────────────────────────────────────────────────

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
function clampSigned(v: number): number {
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/**
 * Deterministic seasonal + day/night temperature at a tick (Phase 5C.1). A TRIANGLE-WAVE
 * season over `DAYS_PER_SEASON` days (piecewise-linear → cross-engine bit-identical,
 * unlike `Math.sin`) in `[−amplitude, +amplitude]` around the baseline, minus a night
 * drop during the dark half of the day. Pure function of `tick` + tunables — no RNG, no
 * wall-clock. `realTime` never enters this (SPEC.md §Determinism).
 */
export function temperatureAt(tick: number, t: Config["tunables"]): number {
  const seasonTicks = t.TICKS_PER_DAY * t.DAYS_PER_SEASON;
  // Triangle wave in [0,1) → [-1,1]: rises 0→1 over the first half, falls 1→0 over the
  // second, mapped so the peak is mid-season (summer) and the trough is season edges.
  const phase = seasonTicks > 0 ? (tick % seasonTicks) / seasonTicks : 0;
  const tri = phase < 0.5 ? phase * 2 : 2 - phase * 2; // 0→1→0
  const season = (tri * 2 - 1) * t.TEMP_SEASON_AMPLITUDE; // [-amp, +amp]
  const dayPhase = (tick % t.TICKS_PER_DAY) / t.TICKS_PER_DAY;
  const isNight = dayPhase >= 0.5;
  return t.TEMP_BASELINE + season - (isNight ? t.TEMP_NIGHT_DROP : 0);
}
function clampUnit(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
/**
 * Logistic sigmoid via the **pinned** `tanhApprox` (identity `σ(x) = ½(tanh(x/2)+1)`),
 * NOT `Math.exp`. This is a state-affecting draw (the contest escape check), so it
 * must use the same engine-independent approximation the brain uses — `Math.exp` is
 * not bit-identical across engines and would break the cross-engine determinism the
 * activation pinning exists to preserve (SPEC.md §Determinism point 3).
 */
function sigmoid(x: number): number {
  return 0.5 * (tanhApprox(x / 2) + 1);
}
