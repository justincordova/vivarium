import { nextStep } from "@worker/pacing";
import { describe, expect, it } from "vitest";

/** Steps completed in `ms` of simulated time when each step costs `workMs`. */
function stepsIn(ms: number, workMs: number, intervalMs: number): number {
  let now = 0;
  let dueAt = 0;
  let steps = 0;
  while (now < ms) {
    now += workMs;
    steps++;
    const next = nextStep(dueAt, now, intervalMs);
    dueAt = next.dueAt;
    now += next.delay;
  }
  return steps;
}

describe("nextStep", () => {
  it("keeps the cadence when a step costs time", () => {
    expect(stepsIn(10_000, 0, 50)).toBe(200);
    expect(stepsIn(10_000, 30, 50)).toBe(200);
  });

  it("runs flat out when steps overrun their slot, still yielding between them", () => {
    expect(nextStep(0, 80, 50)).toEqual({ dueAt: 81, delay: 1 });
    expect(stepsIn(8_100, 80, 50)).toBe(100);
  });

  it("does not burst to repay time lost to one slow step", () => {
    const afterStall = nextStep(0, 5_000, 50);
    const following = nextStep(afterStall.dueAt, afterStall.dueAt + 5, 50);
    expect(following.delay).toBe(45);
  });

  it("never returns a busy-spin delay for a nonsensical interval", () => {
    for (const bad of [0, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(nextStep(100, 100, bad).delay).toBe(1);
    }
  });
});
