/**
 * interpolate.ts — smooth creature motion between worker frames.
 *
 * The worker posts a frame every `MS_PER_TICK × ticksPerFrame` (~20 Hz), so a display
 * running at 60–120 Hz would otherwise show each position for several refreshes and
 * then jump — at 8× speed, eight ticks of travel at once. The canvas instead shows the
 * previous frame blended toward the newest one over the expected gap, i.e. one frame
 * behind the sim. Only creature position and heading are blended; everything else
 * (appearance, plants, flashes, terrain) is taken from the newest frame as-is.
 *
 * Pure and display-only: it never feeds back into the simulation.
 */

import type { CreatureFrame, RenderFrame } from "@worker/protocol";

/**
 * Larger tick gaps than this are not motion but a jump (a +100 step, a world swap, a
 * catch-up) — those cut straight to the new frame instead of sliding across the map.
 */
export const MAX_BLEND_TICKS = 16;

/** Shortest signed angular difference b − a, in (−π, π]. */
function angleDelta(a: number, b: number): number {
  const d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) return d - 2 * Math.PI;
  if (d <= -Math.PI) return d + 2 * Math.PI;
  return d;
}

/** Whether two frames are consecutive views of the same world, close enough to blend. */
export function canBlend(prev: RenderFrame, next: RenderFrame): boolean {
  const gap = next.tick - prev.tick;
  return (
    gap > 0 &&
    gap <= MAX_BLEND_TICKS &&
    prev.worldWidth === next.worldWidth &&
    prev.worldHeight === next.worldHeight
  );
}

/**
 * Blends one pair of frames. Build it when a new frame arrives, then call `at(alpha)`
 * every animation frame; the id → index lookup is paid once per pair, not per call.
 */
export class FrameBlend {
  readonly prev: RenderFrame;
  readonly next: RenderFrame;
  /** For each creature in `next`, its index in `prev`, or −1 if it was just born. */
  private readonly from: Int32Array;
  private readonly x: Float32Array;
  private readonly y: Float32Array;
  private readonly heading: Float32Array;

  constructor(prev: RenderFrame, next: RenderFrame) {
    this.prev = prev;
    this.next = next;
    const n = next.creatures.count;
    this.from = new Int32Array(n).fill(-1);
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.heading = new Float32Array(n);
    const pc = prev.creatures;
    const index = new Map<number, number>();
    for (let i = 0; i < pc.count; i++) index.set(pc.ids[i] as number, i);
    for (let i = 0; i < n; i++) this.from[i] = index.get(next.creatures.ids[i] as number) ?? -1;
  }

  /**
   * The frame to draw at `alpha` of the way from `prev` to `next` (clamped to 0..1).
   * Returns `next` itself at 1, so a settled view is the same object every call and the
   * canvas can skip redrawing it.
   */
  at(alpha: number): RenderFrame {
    if (!(alpha < 1)) return this.next;
    const a = alpha > 0 ? alpha : 0;
    const pc = this.prev.creatures;
    const nc = this.next.creatures;
    for (let i = 0; i < nc.count; i++) {
      const j = this.from[i] as number;
      const nx = nc.x[i] as number;
      const ny = nc.y[i] as number;
      const nh = nc.heading[i] as number;
      if (j < 0) {
        this.x[i] = nx;
        this.y[i] = ny;
        this.heading[i] = nh;
        continue;
      }
      const px = pc.x[j] as number;
      const py = pc.y[j] as number;
      const ph = pc.heading[j] as number;
      this.x[i] = px + (nx - px) * a;
      this.y[i] = py + (ny - py) * a;
      this.heading[i] = ph + angleDelta(ph, nh) * a;
    }
    const creatures: CreatureFrame = { ...nc, x: this.x, y: this.y, heading: this.heading };
    return { ...this.next, creatures };
  }
}
