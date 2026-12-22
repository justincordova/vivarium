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
   * A dense grid over exactly the block of cells the points occupy, stored flat: cell
   * `k = (cx - minCx) * rows + (cy - minCy)` owns the slots `starts[k]..starts[k + 1]`
   * of `items` (indices into `points`, in insertion order), with their coordinates
   * alongside in `xs`/`ys`. This is rebuilt every tick for every plant (tens of
   * thousands), so it allocates no per-cell arrays and a distance test never touches the
   * point object. Column-major, so each `cx` of a query block is one contiguous run.
   * Bounding the grid to the occupied block also bounds every query: a cell outside it is
   * empty by construction, so the scan clamps to it — a huge radius costs the occupied
   * area, not `radius²`.
   */
  private readonly starts: Int32Array;
  private readonly items: Int32Array;
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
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
    // Counting sort by cell: size each cell, prefix-sum into starts, then place the
    // points in array order (index-based; no Set/Object.keys iteration).
    const cellOf = new Int32Array(points.length);
    const starts = new Int32Array(this.cols * this.rows + 1);
    let placed = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i] as SpatialPoint;
      const cx = this.cellCoord(p.x);
      const cy = this.cellCoord(p.y);
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        cellOf[i] = -1;
        continue;
      }
      const k = (cx - this.minCx) * this.rows + (cy - this.minCy);
      cellOf[i] = k;
      starts[k + 1] = (starts[k + 1] as number) + 1;
      placed++;
    }
    for (let k = 1; k < starts.length; k++) {
      starts[k] = (starts[k] as number) + (starts[k - 1] as number);
    }
    const next = starts.slice();
    this.starts = starts;
    this.items = new Int32Array(placed);
    this.xs = new Float64Array(placed);
    this.ys = new Float64Array(placed);
    for (let i = 0; i < points.length; i++) {
      const k = cellOf[i] as number;
      if (k < 0) continue;
      const p = points[i] as SpatialPoint;
      const slot = next[k] as number;
      next[k] = slot + 1;
      this.items[slot] = i;
      this.xs[slot] = p.x;
      this.ys[slot] = p.y;
    }
  }

  private cellCoord(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  /**
   * Indices of every point within `radius` of `(x, y)` — the one scan every query is
   * built on. Visits the cells overlapping the disc's bounding box column-major (cx
   * outer, cy inner), each in insertion order, and applies the exact `withinRadius` test.
   */
  private indicesWithin(x: number, y: number, radius: number): number[] {
    const out: number[] = [];
    const minCx = Math.max(this.minCx, this.cellCoord(x - radius));
    const maxCx = Math.min(this.minCx + this.cols - 1, this.cellCoord(x + radius));
    const minCy = Math.max(this.minCy, this.cellCoord(y - radius));
    const maxCy = Math.min(this.minCy + this.rows - 1, this.cellCoord(y + radius));
    if (minCy > maxCy) return out;
    for (let cx = minCx; cx <= maxCx; cx++) {
      const column = (cx - this.minCx) * this.rows - this.minCy;
      const end = this.starts[column + maxCy + 1] as number;
      for (let s = this.starts[column + minCy] as number; s < end; s++) {
        const dx = (this.xs[s] as number) - x;
        const dy = (this.ys[s] as number) - y;
        if (withinRadius(dx, dy, radius)) out.push(this.items[s] as number);
      }
    }
    return out;
  }

  /**
   * Ids of all indexed points within `radius` of `(x, y)`. A bounded query
   * (O(neighbors)) callers use to avoid O(N) scans.
   */
  queryWithin(x: number, y: number, radius: number): number[] {
    const hits = this.indicesWithin(x, y, radius);
    const out: number[] = [];
    for (let i = 0; i < hits.length; i++) {
      const p = this.points[hits[i] as number] as P;
      out.push(p.id);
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
    const hits = this.indicesWithin(x, y, radius);
    const out: P[] = [];
    for (let i = 0; i < hits.length; i++) {
      const p = this.points[hits[i] as number] as P;
      out.push(p);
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
    const hits = this.indicesWithin(x, y, radius);
    let best: P | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < hits.length; i++) {
      const p = this.points[hits[i] as number] as P;
      const dx = p.x - x;
      const dy = p.y - y;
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
    const hits = this.indicesWithin(x, y, radius);
    let count = 0;
    for (let i = 0; i < hits.length; i++) {
      const p = this.points[hits[i] as number] as P;
      if (predicate(p)) count++;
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
