import { describe, expect, it } from "vitest";
import { biggestBloodline } from "../../src/ui/Notables";

describe("biggestBloodline", () => {
  it("picks the bloodline with the most living members, lower root on ties", () => {
    expect(biggestBloodline({ 9: 4, 3: 7, 5: 7 })).toEqual({ lineage: 3, count: 7 });
  });

  it("is null when nobody is alive", () => {
    expect(biggestBloodline({})).toBeNull();
    expect(biggestBloodline({ 2: 0 })).toBeNull();
  });
});
