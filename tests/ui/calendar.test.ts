import { makeDefaultConfig } from "@sim/config";
import { temperatureAt } from "@sim/tick";
import { calendarAt, describeCalendar } from "@ui/calendar";
import { describe, expect, it } from "vitest";

describe("calendarAt", () => {
  it("counts days from one and marks the dark half as night", () => {
    expect(calendarAt(0, 1000, 30)).toEqual({ day: 1, season: "winter", night: false });
    expect(calendarAt(499, 1000, 30)?.night).toBe(false);
    expect(calendarAt(500, 1000, 30)?.night).toBe(true);
    expect(calendarAt(1000, 1000, 30)?.day).toBe(2);
  });

  it("names summer where the sim is warmest and winter where it is coldest", () => {
    const t = makeDefaultConfig().tunables;
    const season = t.TICKS_PER_DAY * t.DAYS_PER_SEASON;
    // Sample at day-time ticks so the night drop doesn't blur the comparison.
    const warm = Math.floor(season / 2 / t.TICKS_PER_DAY) * t.TICKS_PER_DAY;
    expect(calendarAt(warm, t.TICKS_PER_DAY, t.DAYS_PER_SEASON)?.season).toBe("summer");
    expect(calendarAt(0, t.TICKS_PER_DAY, t.DAYS_PER_SEASON)?.season).toBe("winter");
    expect(temperatureAt(warm, t)).toBeGreaterThan(temperatureAt(0, t));
    expect(calendarAt(season / 4, t.TICKS_PER_DAY, t.DAYS_PER_SEASON)?.season).toBe("spring");
    expect(calendarAt((season * 3) / 4, t.TICKS_PER_DAY, t.DAYS_PER_SEASON)?.season).toBe("autumn");
    expect(calendarAt(season, t.TICKS_PER_DAY, t.DAYS_PER_SEASON)?.season).toBe("winter");
  });

  it("says nothing for lengths that can't drive a clock", () => {
    expect(calendarAt(10, 0, 30)).toBeNull();
    expect(calendarAt(10, 1000, Number.NaN)).toBeNull();
    expect(calendarAt(10, Number.POSITIVE_INFINITY, 30)).toBeNull();
    expect(calendarAt(Number.NaN, 1000, 30)).toBeNull();
  });

  it("reads as a short phrase", () => {
    expect(describeCalendar({ day: 1234, season: "autumn", night: true })).toBe(
      "day 1,234 · autumn · night",
    );
    expect(describeCalendar({ day: 3, season: "spring", night: false })).toBe("day 3 · spring");
  });
});
