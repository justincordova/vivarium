/**
 * pacing.ts — when the worker's next step is due.
 *
 * A step runs `ticksPerFrame` ticks and then waits for the next frame slot. The slot is
 * `MS_PER_TICK` long at every speed: speed changes how many ticks fit in a slot, never how
 * long the slot is (scaling both cancels out, and every speed runs at 1×).
 */

/** Shortest wait between steps, so queued commands (pause!) always get a turn. */
const MIN_DELAY_MS = 1;

/**
 * Given when the step that just ran was due and the time now it has finished, return when
 * the next one is due and how long to wait for it. Waiting for a deadline rather than for
 * a full interval keeps the time spent computing from slowing the world down.
 *
 * A step that overran its slot restarts the schedule from now: the world runs as fast as
 * it can but never banks the missed time into a later burst. A nonsensical interval
 * (≤0, NaN) falls back to the minimum wait instead of a busy spin.
 */
export function nextStep(
  dueAt: number,
  now: number,
  intervalMs: number,
): { dueAt: number; delay: number } {
  const interval = Number.isFinite(intervalMs) && intervalMs > MIN_DELAY_MS ? intervalMs : 1;
  const next = Math.max(dueAt + interval, now + MIN_DELAY_MS);
  return { dueAt: next, delay: next - now };
}
