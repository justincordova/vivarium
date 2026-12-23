/**
 * commands.ts — pure, conservation-correct World mutators for the Phase 3 god-powers
 * (Task 3.1). Applied by `sim.worker.ts` at the tick boundary (never mid-resolve) so
 * determinism and the closed energy/water ledgers are preserved.
 *
 * **Every quantum movement goes through `energy.ts` transfers — nothing is minted or
 * destroyed.** Spawn draws from the reservoir/water; delete mirrors the sim's own
 * death path (energy→corpse, hydration→local water cell); paint moves ledger quanta
 * to/from the reservoir, and water paint is a local redistribution (no reservoir for
 * water exists). `totalEnergy`/`totalWater` hold exactly the tick after any op.
 *
 * Kept out of `sim/` (it's a UI/worker concern) but imports only sim TYPES + the
 * transfer helpers — never render/ui. Node-testable (no Worker/DOM).
 */

import { arrowCount } from "@sim/brain";
import * as C from "@sim/constants";
import {
  type Compartment,
  cellCompartment,
  fieldCompartment,
  transfer,
  transferUpTo,
} from "@sim/energy";
import { TRAIT_GENES, TRAIT_RANGE, type TraitGene } from "@sim/genetics";
import { registerLineage } from "@sim/history";
import { maxHealth } from "@sim/tick";
import { clampTunable } from "@sim/tunables";
import type { Allele, Corpse, Creature, Genome, Tunables, World } from "@sim/types";
import { seedBrainWiring } from "@sim/world";
import type { DeathCause, Family, GenomePatch, PaintField, SpawnSpec } from "./protocol";

/** Grid cell index for a world position (mirrors sim's cellIndexOf/cellIndex). */
export function cellIndexOf(world: World, x: number, y: number): number {
  const { gridCols, gridRows, worldWidth, worldHeight } = world.config;
  const col = Math.min(gridCols - 1, Math.max(0, Math.floor((x / worldWidth) * gridCols)));
  const row = Math.min(gridRows - 1, Math.max(0, Math.floor((y / worldHeight) * gridRows)));
  return row * gridCols + col;
}

/**
 * The living creature a "find this bloodline" request should land on: the eldest member
 * of the founder lineage `lineage`, so the camera settles on someone likely to stay alive
 * a while. Ties go to the lower id (creature order is stable). `null` if none are alive.
 */
export function eldestOfLineage(world: World, lineage: number): number | null {
  let best: Creature | null = null;
  for (const c of world.creatures) {
    if ((world.lineageRoots[c.id] ?? c.id) !== lineage) continue;
    if (best === null || c.age > best.age || (c.age === best.age && c.id < best.id)) best = c;
  }
  return best === null ? null : best.id;
}

/**
 * Where a creature stands in its family right now: its founder lineage, how many of its
 * children are alive, and how many living creatures share its bloodline (itself included).
 */
export function familyOf(world: World, c: Creature): Family {
  const lineage = world.lineageRoots[c.id] ?? c.id;
  let children = 0;
  let kin = 0;
  for (const o of world.creatures) {
    if (o.parentId === c.id) children++;
    if ((world.lineageRoots[o.id] ?? o.id) === lineage) kin++;
  }
  return { lineage, children, kin };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ─────────────────────────────────────────────────────────────────────────────
// spawn
// ─────────────────────────────────────────────────────────────────────────────

/** The living creature nearest `(x, y)` — lowest id on a tie — or null in an empty world. */
function nearestCreature(world: World, x: number, y: number): Creature | null {
  let best: Creature | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const c of world.creatures) {
    const d = (c.x - x) ** 2 + (c.y - y) ** 2;
    if (d < bestD || (d === bestD && best !== null && c.id < best.id)) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

/**
 * Build a diploid genome from an expressed-trait spec: both alleles of each given trait
 * set to its (clamped) value. Everything the spec leaves out — other traits, the whole
 * brain — is copied from the nearest `native`, so a spawn can breed with the creatures
 * around it: a blank brain sits far past the mating distance from any evolved one. In an
 * empty world it falls back to mid-range traits and the founders' minimal seed wiring.
 * No RNG — spawns are deterministic given the spec and the world.
 */
function genomeFromSpec(spec: SpawnSpec, native: Creature | null, hidden: number): Genome {
  let g: Genome;
  if (native !== null) {
    g = structuredClone(native.genome);
  } else {
    const arrows = arrowCount(hidden);
    g = {
      weightsA: new Float32Array(arrows),
      weightsB: new Float32Array(arrows),
      enabledA: new Uint8Array(arrows),
      enabledB: new Uint8Array(arrows),
    } as Genome;
    seedBrainWiring(g, hidden);
  }
  for (const gene of TRAIT_GENES) {
    if (native !== null && !Object.hasOwn(spec.traits, gene)) continue;
    const [lo, hi] = TRAIT_RANGE[gene];
    // A non-finite trait falls back to mid-range: `clamp(NaN, …)` is NaN, and a NaN
    // allele turns every derived stat (and the ledger arithmetic that reads them) NaN.
    const raw = spec.traits[gene];
    const v = clamp(typeof raw === "number" && Number.isFinite(raw) ? raw : (lo + hi) / 2, lo, hi);
    g[gene] = [v, v] as Allele;
  }
  const hue = Number.isFinite(spec.hue) ? ((spec.hue % 360) + 360) % 360 : 0;
  g.hue = [hue, hue];
  return g;
}

/**
 * Spawn a creature at `spec.{x,y}` with energy/hydration drawn from the reservoir and
 * the local water cell (saturating — you can't spawn energy the world doesn't have).
 * Returns the new creature's id. Conserves both ledgers: the endowment is transferred
 * in, never minted. Spawn intentionally bypasses `CREATURE_CAP` — it is a god-power.
 */
export function applySpawn(world: World, spec: SpawnSpec): number {
  // Validate every numeric field BEFORE any ledger transfer. `clamp(NaN,…)` returns NaN
  // (both comparisons are false), and a NaN coordinate/endowment then either poisons the
  // cell compartment or makes the second transfer throw mid-way — after the first has
  // already moved energy out of the reservoir into a creature local that never reaches
  // `world.creatures`, permanently destroying that energy from the closed ledger. The
  // worker validates, never trusts the sender. Returns -1 (a sentinel the handler won't
  // find in `world.creatures`, so no creature reply is posted) for a rejected spec.
  if (
    !Number.isFinite(spec.x) ||
    !Number.isFinite(spec.y) ||
    !Number.isFinite(spec.energy) ||
    !Number.isFinite(spec.hydration)
  ) {
    return -1;
  }
  const x = clamp(spec.x, 0, world.config.worldWidth);
  const y = clamp(spec.y, 0, world.config.worldHeight);
  const genome = genomeFromSpec(spec, nearestCreature(world, x, y), world.config.hidden);
  return place(world, { x, y, genome, energy: spec.energy, hydration: spec.hydration }, null);
}

/** Endowment of a clone: enough to live on and breed from, as for a spawn. */
const CLONE_ENERGY = 900;
const CLONE_HYDRATION = 400;
/** How far beside its original a clone appears, in world units. */
const CLONE_OFFSET = 4;

/** How many cells out a newborn's water is gathered from. */
const WATER_GATHER_RINGS = 8;

/** Fill `into` with up to `want` water from the cell at (x, y), then from ever wider rings
 * around it: one creature's endowment can be more than a dry cell holds. */
function gatherWater(world: World, x: number, y: number, into: Compartment, want: number): void {
  const { gridCols: cols, gridRows: rows } = world.config;
  const home = cellIndexOf(world, x, y);
  const c0 = home % cols;
  const r0 = Math.floor(home / cols);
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

/**
 * Place an exact genetic copy of creature `id` beside it, as its child (so it joins the
 * bloodline). It starts life fresh: age 0, full health, no memory. Returns the new id,
 * or -1 if the original is no longer alive or there is no water nearby to give it.
 */
export function applyClone(world: World, id: number): number {
  const source = world.creatures.find((c) => c.id === id);
  if (source === undefined) return -1;
  // A step to the side the world has room on, so the two don't sit exactly on top of each
  // other and a click can still pick either.
  const side = source.x < world.config.worldWidth / 2 ? CLONE_OFFSET : -CLONE_OFFSET;
  const x = clamp(source.x + side, 0, world.config.worldWidth);
  const { y } = source;
  const genome = structuredClone(source.genome);
  return place(world, { x, y, genome, energy: CLONE_ENERGY, hydration: CLONE_HYDRATION }, id);
}

/** Add a newborn to the world, its endowment transferred in from the reservoir and the
 * water around it. `parentId` null founds a new bloodline. Returns -1, with nothing moved,
 * when it needs water and there is none nearby: it would die on the next tick. */
function place(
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

/**
 * Why a creature that has left the world died. `c` is the removed object: the sim leaves
 * its age and health at their final values but drains energy and hydration into the
 * corpse and the water, so those come from `last`, the reserves it was last seen with.
 */
export function deathCause(c: Creature, last: { energy: number; hydration: number }): DeathCause {
  if (c.health <= 0) return "killed";
  if (c.age >= (c.genome.maxLifespan[0] + c.genome.maxLifespan[1]) / 2) return "old age";
  return last.hydration < last.energy ? "thirst" : "hunger";
}

// ─────────────────────────────────────────────────────────────────────────────
// delete
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Delete a creature by id — an instant death. Mirrors the sim's own removal
 * conservation exactly: its energy becomes a corpse, its hydration returns to the
 * local water cell. Returns true if a creature was removed.
 */
export function applyDelete(world: World, id: number): boolean {
  const idx = world.creatures.findIndex((c) => c.id === id);
  if (idx < 0) return false;
  const c = world.creatures[idx] as Creature;
  const corpse: Corpse = { id: world.nextId++, x: c.x, y: c.y, energy: 0 };
  if (c.energy > 0) {
    transfer(fieldCompartment(c, "energy"), fieldCompartment(corpse, "energy"), c.energy);
  }
  if (c.hydration > 0) {
    const cell = cellCompartment(world.fields.water, cellIndexOf(world, c.x, c.y));
    transfer(fieldCompartment(c, "hydration"), cell, c.hydration);
  }
  world.corpses.push(corpse);
  world.creatures.splice(idx, 1);
  const idIdx = world.creatureIds.indexOf(id);
  if (idIdx >= 0) world.creatureIds.splice(idIdx, 1);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// editGenome
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Apply a typed per-allele genome edit. Trait/hue edits clamp to the gene's legal
 * range. Brain-arrow edits set the weight/enable bit on one homolog, then invalidate
 * the derived-weights cache and zero the recurrent `hidden` vector (a changed brain
 * makes stale recurrent state undefined). Returns true if applied.
 */
export function applyEditGenome(world: World, id: number, patch: GenomePatch): boolean {
  const c = world.creatures.find((cr) => cr.id === id);
  if (c === undefined) return false;
  const g = c.genome;
  if (patch.kind === "trait") {
    // Reject a non-finite value before it enters the genome. A NaN/±Infinity here would
    // propagate through the deterministic brain forward pass (patchbayForward's masked
    // sum → tanhApprox → NaN actions → NaN heading/velocity/position) and permanently
    // corrupt the creature's state and the spatial hash. `clamp(NaN, lo, hi)` returns
    // NaN (both comparisons are false), so the clamp is NOT a guard. Mirrors the
    // `Number.isFinite` reject in `applySetParam` — the worker validates, never trusts
    // the sender (a hand-crafted postMessage can carry any float).
    if (!Number.isFinite(patch.value)) return false;
    // A diploid gene has exactly two alleles; any other index would grow the tuple.
    if (patch.allele !== 0 && patch.allele !== 1 && patch.allele !== "both") return false;
    const slots: (0 | 1)[] = patch.allele === "both" ? [0, 1] : [patch.allele];
    if (patch.gene === "hue") {
      const v = ((patch.value % 360) + 360) % 360;
      for (const i of slots) g.hue[i] = v;
      return true;
    }
    if (!(TRAIT_GENES as readonly string[]).includes(patch.gene)) return false;
    const gene = patch.gene as TraitGene;
    const [lo, hi] = TRAIT_RANGE[gene];
    for (const i of slots) g[gene][i] = clamp(patch.value, lo, hi);
    return true;
  }
  // arrow edit
  // Bound by THIS genome's arrow count, which follows `config.hidden` (an experiment
  // world can differ from the default `C.ARROWS`).
  if (!Number.isInteger(patch.arrow) || patch.arrow < 0 || patch.arrow >= g.weightsA.length) {
    return false;
  }
  // Same non-finite guard as the trait path: a NaN/±Infinity brain weight poisons the
  // forward pass and desyncs determinism. Reject rather than write it.
  if (patch.weight !== undefined && !Number.isFinite(patch.weight)) return false;
  // The enable bit is a 0/1 mask. `patchbayForward` multiplies by `enabled[k]` raw
  // (masked accumulation), so a crafted value other than 0/1 — e.g. 5 — would SCALE that
  // arrow's contribution rather than merely enabling it, silently corrupting the forward
  // pass (and the value persists in the Uint8Array homolog, propagating via inheritance).
  // Reject anything that is not exactly 0 or 1, the same "worker validates, never trusts
  // the sender" guard the weight path applies.
  if (patch.enabled !== undefined && patch.enabled !== 0 && patch.enabled !== 1) return false;
  const weights = patch.homolog === "A" ? g.weightsA : g.weightsB;
  const enabled = patch.homolog === "A" ? g.enabledA : g.enabledB;
  if (patch.weight !== undefined) weights[patch.arrow] = patch.weight;
  if (patch.enabled !== undefined) enabled[patch.arrow] = patch.enabled;
  // Invalidate the derived-weights cache (a no-op today — RuleBasedBrain never
  // populates `.derived`; load-bearing for the Phase 4 patchbay swap, when `derive()`
  // will) and reset the recurrent hidden state (live now).
  c.derived = undefined;
  c.hidden = new Float32Array(world.config.hidden);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// paint
// ─────────────────────────────────────────────────────────────────────────────

/** Cells within Chebyshev radius `brush` of `center` (a square brush neighborhood). */
function brushCells(world: World, center: number, brush: number): number[] {
  const cols = world.config.gridCols;
  const rows = world.config.gridRows;
  const cx = center % cols;
  const cy = Math.floor(center / cols);
  const out: number[] = [];
  for (let dy = -brush; dy <= brush; dy++) {
    for (let dx = -brush; dx <= brush; dx++) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      out.push(ny * cols + nx);
    }
  }
  return out;
}

/**
 * Paint a field cell. `delta` is a signed integer quantum change at `cell`.
 *
 *  - **fertility / light** — ledger fields with a reservoir. `delta > 0` moves quanta
 *    reservoir→cell (saturating on the reservoir); `delta < 0` moves cell→reservoir.
 *    Quanta are conserved (they move to/from `solarReservoir`).
 *  - **water** — no reservoir exists (SPEC.md §Water). Paint is a LOCAL
 *    redistribution: `delta < 0` (drought) pulls water from the center out to the
 *    brush ring; `delta > 0` pulls from the ring into the center. `totalWater` holds
 *    exactly and the water visibly moves within the field. Net removal isn't
 *    representable (no atmosphere) — the UI labels this "move water," not "remove."
 *  - **temperature / scent** — non-ledgered modulators; set/added directly.
 *
 * Returns whether the world actually CHANGED. A paint can legitimately be a no-op — a
 * drought on an already-dry cell, a flood with a dry brush ring, a zero delta, an
 * out-of-range cell — and Terrarium must not debit influence for one, so the caller needs
 * to be able to tell a real edit from a no-op.
 */
export function applyPaint(
  world: World,
  field: PaintField,
  cell: number,
  delta: number,
  brush = 1,
): boolean {
  const cells = world.config.gridCols * world.config.gridRows;
  // Integer only: a fractional (or NaN) index reads `undefined` from the typed array, so
  // the ledger debit lands while the credit to `arr[1.5]` is a silent no-op — quanta
  // destroyed. `cell < 0 || cell >= cells` alone lets both through.
  if (!Number.isInteger(cell) || cell < 0 || cell >= cells) return false;
  // A non-finite `delta` poisons sim-read fields: `Math.round(NaN)` is NaN, which
  // persists in the Float32Array temperature/scent modulators (read by the deterministic
  // brain) → NaN sensors → NaN actions → irreversible determinism corruption, and throws
  // out of the ledger paths' integer-guarded transfers uncaught. Reject before any write,
  // mirroring the `Number.isFinite` guards in `applyEditGenome`/`applySetParam` — the
  // worker validates, never trusts the sender (a hand-crafted postMessage carries any
  // float).
  if (!Number.isFinite(delta)) return false;
  const d = Math.round(delta);
  // Clamp `brush` to the grid: an unbounded value makes `brushCells` iterate
  // (2·brush+1)² cells (the in-bounds `continue` filters OUTPUT, not iteration), hanging
  // the worker in a tight synchronous loop — a denial of service reachable from a crafted
  // message. NaN collapses to the default 1.
  const maxBrush = Math.max(world.config.gridCols, world.config.gridRows);
  brush = Number.isFinite(brush) ? Math.min(Math.max(0, Math.floor(brush)), maxBrush) : 1;

  if (field === "temperature" || field === "scent") {
    // Use the rounded `d`, not the raw float: these modulators are read by sensors
    // that feed the deterministic tick, so a fractional delta would inject a
    // non-integer into a sim-read field (the quantize-on-entry rule applies here too).
    if (d === 0) return false;
    const arr = world.fields[field];
    for (const idx of brushCells(world, cell, brush)) {
      arr[idx] = (arr[idx] as number) + d;
    }
    return true;
  }

  if (field === "fertility" || field === "light") {
    const arr = world.fields[field];
    const reservoir = fieldCompartment(world, "solarReservoir");
    const target = cellCompartment(arr, cell);
    if (d > 0) return transferUpTo(reservoir, target, d) > 0;
    if (d < 0) return transferUpTo(target, reservoir, -d) > 0;
    return false;
  }

  // water — local redistribution between center and the brush ring.
  const water = world.fields.water;
  const center = cellCompartment(water, cell);
  const ring = brushCells(world, cell, brush).filter((idx) => idx !== cell);
  if (ring.length === 0) return false;

  if (d < 0) {
    // Drought at center: move up to |d| out of the center, spread across the ring.
    const moveTotal = Math.min(-d, center.get());
    if (moveTotal <= 0) return false; // the centre is already dry — nothing to move
    const per = Math.floor(moveTotal / ring.length);
    let remainder = moveTotal - per * ring.length;
    for (const idx of ring) {
      let q = per;
      if (remainder > 0) {
        q += 1;
        remainder -= 1;
      }
      if (q > 0) transfer(center, cellCompartment(water, idx), q);
    }
    return true;
  }
  if (d > 0) {
    // Flood center: pull up to d total from the ring (saturating per cell) into center.
    let need = d;
    let movedTotal = 0;
    for (const idx of ring) {
      if (need <= 0) break;
      const src = cellCompartment(water, idx);
      // transferUpTo already saturates at src.get(); pass `need` directly.
      const moved = transferUpTo(src, center, need);
      need -= moved;
      movedTotal += moved;
    }
    return movedTotal > 0; // a dry ring has nothing to give
  }
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// setParam
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Live-set a tunable in `world.config.tunables`. `tick()` reads every UI-mutable
 * tunable from there (never from `constants.ts`), so this changes the sim's behavior
 * on the next tick and is captured in the serialized `world.config`. Only known
 * numeric scalar keys are accepted, and the value is clamped into the key's legal
 * range (`clampTunable`). Returns true if applied.
 */
export function applySetParam(world: World, key: string, value: number): boolean {
  const t = world.config.tunables as unknown as Record<string, unknown>;
  if (!Object.hasOwn(t, key)) return false;
  if (typeof t[key] !== "number") return false;
  const clamped = clampTunable(key as keyof Tunables, value);
  if (clamped === null) return false;
  (world.config.tunables as unknown as Record<string, number>)[key] = clamped;
  return true;
}

/** Whether a tunable key is a live-editable numeric scalar (for the UI to enumerate). */
export function isNumericTunable(key: string, tunables: Tunables): boolean {
  return typeof (tunables as unknown as Record<string, unknown>)[key] === "number";
}
