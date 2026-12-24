/**
 * place.ts — adding a creature to a running world by any route but birth: a god power, or
 * hunters wandering in. Its endowment is transferred from the reservoir and the water around
 * it, so both ledgers stay closed. Part of `sim/`.
 */

import * as C from "./constants";
import {
  type Compartment,
  cellCompartment,
  fieldCompartment,
  toQuantum,
  transferUpTo,
} from "./energy";
import { expressTrait } from "./genetics";
import { pushLineageEvent, registerLineage } from "./history";
import { maxHealth } from "./tick";
import type { Creature, Genome, World } from "./types";
import { HUNTER_BODY, seedBrainWiring } from "./world";

/** How many cells out a newcomer's water is gathered from. */
const WATER_GATHER_RINGS = 8;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Fill `into` with up to `want` water from the cell at (x, y), then from ever wider rings
 * around it: one creature's endowment can be more than a dry cell holds. */
function gatherWater(world: World, x: number, y: number, into: Compartment, want: number): void {
  const { gridCols: cols, gridRows: rows, worldWidth, worldHeight } = world.config;
  const c0 = clamp(Math.floor((x / worldWidth) * cols), 0, cols - 1);
  const r0 = clamp(Math.floor((y / worldHeight) * rows), 0, rows - 1);
  let left = want;
  for (let ring = 0; ring <= WATER_GATHER_RINGS && left > 0; ring++) {
    for (let r = Math.max(0, r0 - ring); r <= Math.min(rows - 1, r0 + ring); r++) {
      for (let c = Math.max(0, c0 - ring); c <= Math.min(cols - 1, c0 + ring); c++) {
        if (Math.max(Math.abs(r - r0), Math.abs(c - c0)) !== ring) continue;
        left -= transferUpTo(cellCompartment(world.fields.water, r * cols + c), into, left);
        if (left <= 0) return;
      }
    }
  }
}

/** Add a newborn to the world. `parentId` null founds a new bloodline. Returns its id, or
 * -1 with nothing moved when it needs water and there is none nearby: it would die on the
 * next tick. */
export function placeCreature(
  world: World,
  at: { x: number; y: number; genome: Genome; energy: number; hydration: number },
  parentId: number | null,
): number {
  const { x, y, genome } = at;
  const creature: Creature = {
    id: -1, // assigned once it is certain to be placed
    parentId,
    x,
    y,
    heading: 0,
    vx: 0,
    vy: 0,
    energy: 0,
    hydration: 0,
    health: 0,
    age: 0,
    genome,
    hidden: new Float32Array(world.config.hidden),
    ruleState: { mode: "wander", targetId: -1, targetKind: "none", committedTicks: 0 },
    actionWindow: new Float32Array(C.ACTIONS),
  };
  creature.health = maxHealth(creature, world.config.tunables);
  const water = Math.max(0, Math.round(at.hydration));
  gatherWater(world, x, y, fieldCompartment(creature, "hydration"), water);
  if (water > 0 && creature.hydration === 0) return -1;
  creature.id = world.nextId++;
  const reservoir = fieldCompartment(world, "solarReservoir");
  transferUpTo(reservoir, fieldCompartment(creature, "energy"), Math.max(0, Math.round(at.energy)));

  world.creatures.push(creature);
  world.creatureIds.push(creature.id);
  // Register it even when it founds its own line, so its descendants inherit that lineage
  // (a founder-style dynasty) instead of each fragmenting into its own root in the
  // speciation view (`registerLineage(child, parentId=spawnId)` resolves via this map).
  registerLineage(world, creature.id, parentId);
  return creature.id;
}

/** How far apart the members of an arriving pack stand, in world units. */
const PACK_SPACING = 4;
const HUNTER_HYDRATION = 150;

/**
 * Let a small pack of hunters wander in from an edge when the world has none and enough
 * prey to feed them. A pack is a handful of animals in a world of about a hundred, so
 * chance alone eventually ends every hunting line, and nothing in a grazing world leads
 * back to one (docs/findings/carnivore-niche.md).
 *
 * Checked every `HUNTER_ARRIVAL_INTERVAL` ticks (0 turns it off). The newcomers carry the
 * brain of the nearest resident, so they can breed with the locals, and a hunter's body.
 * They may take the world past `CREATURE_CAP`, as a god power may: a full world is where
 * there is most to hunt, and births wait until it has thinned.
 */
export function arriveHunters(world: World): void {
  const t = world.config.tunables;
  if (t.HUNTER_ARRIVAL_INTERVAL <= 0 || world.tick % t.HUNTER_ARRIVAL_INTERVAL !== 0) return;
  const pop = world.creatures.length;
  if (t.HUNTER_PACK <= 0 || pop < t.HUNTER_MIN_PREY) return;
  if (world.solarReservoir < t.HUNTER_PACK * toQuantum(t.HUNTER_ENERGY)) return;
  for (let i = 0; i < pop; i++) {
    if (expressTrait((world.creatures[i] as Creature).genome.diet) > 0.5) return;
  }

  const { worldWidth: w, worldHeight: h, hidden } = world.config;
  const rng = world.rng.spawn;
  const along = rng.next();
  const side = Math.floor(rng.next() * 4);
  const x0 = side === 0 ? 0 : side === 1 ? w : along * w;
  const y0 = side === 2 ? 0 : side === 3 ? h : along * h;

  let resident = world.creatures[0] as Creature;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pop; i++) {
    const c = world.creatures[i] as Creature;
    const d = (c.x - x0) * (c.x - x0) + (c.y - y0) * (c.y - y0);
    if (d < best) {
      resident = c;
      best = d;
    }
  }

  let root = -1;
  for (let i = 0; i < t.HUNTER_PACK; i++) {
    const genome = structuredClone(resident.genome);
    const { size, speed, diet, aggression } = HUNTER_BODY;
    genome.size = [size, size];
    genome.speed = [speed, speed];
    genome.diet = [diet, diet];
    genome.aggression = [aggression, aggression];
    // Grazers have no use for the strike circuit, so it may have drifted away in them.
    if (world.config.brainKind === "patchbay") seedBrainWiring(genome, hidden);
    // Spread along the edge they came in by, folded back at a corner.
    const step = i * PACK_SPACING;
    const x = side < 2 ? x0 : x0 + step <= w ? x0 + step : clamp(x0 - step, 0, w);
    const y = side >= 2 ? y0 : y0 + step <= h ? y0 + step : clamp(y0 - step, 0, h);
    const at = { x, y, genome, energy: toQuantum(t.HUNTER_ENERGY), hydration: HUNTER_HYDRATION };
    const id = placeCreature(world, at, null);
    if (id === -1) continue;
    // One bloodline, but nobody's children: they were not born here.
    if (root === -1) root = id;
    else world.lineageRoots[id] = root;
  }
  // Stamped with the tick being completed, like the events `recordHistory` adds after it:
  // offline catch-up collects each tick's news by that number.
  if (root !== -1) {
    pushLineageEvent(world, { kind: "hunters", tick: world.tick + 1, lineage: root });
  }
}
