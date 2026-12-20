/**
 * spatial.ts — hash-grid neighbor index + the single canonical `localDensity`.
 *
 * Sensors (nearest food/threat/mate, density #11) and contest reach all query
 * this. Density-dependent removal and sensor #11 must read the **same**
 * `localDensity` (SPEC.md §Removal, §Sensors — "there is exactly one density
 * definition in the sim").
 *
 * Determinism: no `Set`/`Object.keys` iteration; results are order-independent
 * because every query resolves ties by ascending entity `id` (SPEC.md §"What
 * counts as food/threat/mate"). Part of `sim/`: imports nothing.
 */

/** A point with a stable id — the unit the grid indexes. */
export interface SpatialPoint {
  id: number;
  x: number;
  y: number;
}

/**
 * Ceiling on the dense grid's cell count. Sim positions are clamped to the world
 * (≤ ~41×41 cells at the default size), so only a corrupted position can hit this —
 * and it should fail loudly rather than allocate gigabytes.
 */
const MAX_GRID_CELLS = 1 << 22;

/** Boundary rule (pinned): a point is "within radius" iff `dist <= radius`. */
function withinRadius(dx: number, dy: number, radius: number): boolean {
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * A uniform hash grid over continuous positions. Built once per query-batch from a
 * point array; rebuilt (not incrementally updated) each tick by the caller. Cell
 * size is passed in — it is a query-cost knob, not a correctness one.
 */
export class SpatialHash<P extends SpatialPoint = SpatialPoint> {
  readonly cellSize: number;
  /**
   * A dense grid of buckets over exactly the block of cells the points occupy:
   * `buckets[(cy - minCy) * cols + (cx - minCx)]` holds the indices into `points` in
   * that cell, in insertion order. Dense rather than a `Map<"cx,cy">` because this is
   * rebuilt every tick for every plant (tens of thousands), and string keys made the
   * build and every query allocate. Bounding the grid to the occupied block also
   * bounds every query: a cell outside it is empty by construction, so the scan
   * clamps to it — a huge radius costs the occupied area, not `radius²`.
   */
  private readonly buckets: (number[] | undefined)[];
  private readonly minCx: number;
  private readonly minCy: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly points: readonly P[];

  constructor(points: readonly P[], cellSize: number) {
    if (cellSize <= 0) throw new Error("cellSize must be > 0");
    this.cellSize = cellSize;
    this.points = points;
    let minCx = Number.POSITIVE_INFINITY;
    let minCy = Number.POSITIVE_INFINITY;
    let maxCx = Number.NEGATIVE_INFINITY;
    let maxCy = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < points.length; i++) {
      const p = points[i] as SpatialPoint;
      const cx = this.cellCoord(p.x);
      const cy = this.cellCoord(p.y);
      // A non-finite position has no cell (it was never returned by a query under the
      // old string-keyed map either, since queries only visit integer cells).
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
      if (cx < minCx) minCx = cx;
      if (cx > maxCx) maxCx = cx;
      if (cy < minCy) minCy = cy;
      if (cy > maxCy) maxCy = cy;
    }
    const empty = minCx > maxCx;
    this.minCx = empty ? 0 : minCx;
    this.minCy = empty ? 0 : minCy;
    this.cols = empty ? 0 : maxCx - minCx + 1;
    this.rows = empty ? 0 : maxCy - minCy + 1;
    if (this.cols * this.rows > MAX_GRID_CELLS) {
      throw new Error(`spatial extent too large (${this.cols}×${this.rows} cells)`);
    }
    this.buckets = new Array(this.cols * this.rows);
    // Index by array position (index-based; no Set/Object.keys iteration).
    for (let i = 0; i < points.length; i++) {
      const p = points[i] as SpatialPoint;
      const cx = this.cellCoord(p.x);
      const cy = this.cellCoord(p.y);
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
      const k = (cy - this.minCy) * this.cols + (cx - this.minCx);
      const bucket = this.buckets[k];
      if (bucket === undefined) this.buckets[k] = [i];
      else bucket.push(i);
    }
  }

  private cellCoord(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  /**
   * Collect indices of every point whose cell overlaps the query disc's bounding
   * box. A superset of the true neighbors (callers apply the exact `withinRadius`
   * test); scanning the bounding block of cells is what makes the query cheap.
   * Visits cells column-major (cx outer, cy inner), each bucket in insertion order.
   */
  private candidateIndices(x: number, y: number, radius: number): number[] {
    const out: number[] = [];
    const lo = (v: number, min: number): number => Math.max(min, this.cellCoord(v));
    const minCx = lo(x - radius, this.minCx);
    const maxCx = Math.min(this.minCx + this.cols - 1, this.cellCoord(x + radius));
    const minCy = lo(y - radius, this.minCy);
    const maxCy = Math.min(this.minCy + this.rows - 1, this.cellCoord(y + radius));
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const bucket = this.buckets[(cy - this.minCy) * this.cols + (cx - this.minCx)];
        if (bucket === undefined) continue;
        for (let b = 0; b < bucket.length; b++) out.push(bucket[b] as number);
      }
    }
    return out;
  }

  /**
   * Ids of all indexed points within `radius` of `(x, y)`. A bounded query
   * (O(neighbors)) callers use to avoid O(N) scans; the exact `withinRadius` filter
   * is applied so results are precise, not just the cell-block superset.
   */
  queryWithin(x: number, y: number, radius: number): number[] {
    const candidates = this.candidateIndices(x, y, radius);
    const out: number[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const p = this.points[candidates[i] as number] as P;
      const dx = p.x - x;
      const dy = p.y - y;
      if (withinRadius(dx, dy, radius)) out.push(p.id);
    }
    return out;
  }

  /**
   * The indexed point objects themselves within `radius` of `(x, y)`, in the same
   * order `queryWithin` returns their ids. Lets a caller that indexed its entities
   * directly (plants, corpses — whose positions never change mid-tick) skip an
   * id→entity lookup per neighbor.
   */
  pointsWithin(x: number, y: number, radius: number): P[] {
    const candidates = this.candidateIndices(x, y, radius);
    const out: P[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const p = this.points[candidates[i] as number] as P;
      const dx = p.x - x;
      const dy = p.y - y;
      if (withinRadius(dx, dy, radius)) out.push(p);
    }
    return out;
  }

  /**
   * Nearest point (by Euclidean distance) within `radius` of `(x, y)` for which
   * `predicate` holds, **ties broken by ascending `id`** — a total, deterministic
   * order independent of scan order. Returns `null` if none qualifies.
   *
   * `predicate` lets the caller express food/threat/mate classification (which is
   * relative to the perceiving creature).
   */
  nearestWithin(x: number, y: number, radius: number, predicate: (p: P) => boolean): P | null {
    const candidates = this.candidateIndices(x, y, radius);
    let best: P | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < candidates.length; i++) {
      const p = this.points[candidates[i] as number] as P;
      const dx = p.x - x;
      const dy = p.y - y;
      if (!withinRadius(dx, dy, radius)) continue;
      if (!predicate(p)) continue;
      const distSq = dx * dx + dy * dy;
      if (
        distSq < bestDistSq ||
        // Exact-distance tie → prefer the lower id (deterministic total order).
        (distSq === bestDistSq && best !== null && p.id < best.id)
      ) {
        best = p;
        bestDistSq = distSq;
      }
    }
    return best;
  }

  /**
   * Count of points within `radius` of `(x, y)` satisfying `predicate` (default:
   * all). **The single canonical density definition** — sensor #11 and
   * density-dependent removal both call this and must never diverge (SPEC.md
   * §Removal). Includes a point at its own position if it is in the index; callers
   * that want to exclude self pass a predicate.
   */
  countWithin(
    x: number,
    y: number,
    radius: number,
    predicate: (p: P) => boolean = () => true,
  ): number {
    const candidates = this.candidateIndices(x, y, radius);
    let count = 0;
    for (let i = 0; i < candidates.length; i++) {
      const p = this.points[candidates[i] as number] as P;
      const dx = p.x - x;
      const dy = p.y - y;
      if (withinRadius(dx, dy, radius) && predicate(p)) count++;
    }
    return count;
  }
}

/**
 * The canonical `localDensity(pos)`: living-agent count within `radius` of a
 * position. A thin, named wrapper over `SpatialHash.countWithin` so there is one
 * import-able density function (SPEC.md §Removal — sensor #11 and the removal
 * penalty read this same value).
 */
export function localDensity(hash: SpatialHash, x: number, y: number, radius: number): number {
  return hash.countWithin(x, y, radius);
}
