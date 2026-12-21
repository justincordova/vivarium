/**
 * The world's calendar, read off its own clock. The sim never names days or seasons;
 * it only lights the first half of each `TICKS_PER_DAY` and runs temperature through a
 * triangle wave over `DAYS_PER_SEASON` days (coldest at the start of the cycle, warmest
 * halfway through; see `temperatureAt` in tick.ts). This file turns those same phases
 * into words for the HUD, so they always agree with the light and cold creatures feel.
 */

export type SeasonName = "winter" | "spring" | "summer" | "autumn";

export interface Calendar {
  /** 1-based day count since the world began. */
  day: number;
  season: SeasonName;
  /** True during the dark half of the day, when the sim adds no light. */
  night: boolean;
}

function phaseOf(tick: number, period: number): number {
  return (((tick % period) + period) % period) / period;
}

/**
 * Quarter the temperature cycle around its extremes: the coldest point (phase 0) sits
 * mid-winter and the warmest (phase 0.5) mid-summer, so spring is the warming and autumn
 * the cooling stretch between them.
 */
function seasonAt(phase: number): SeasonName {
  if (phase < 0.125 || phase >= 0.875) return "winter";
  if (phase < 0.375) return "spring";
  if (phase < 0.625) return "summer";
  return "autumn";
}

/**
 * Returns null when either length can't drive a clock (not a positive finite number), so
 * the HUD says nothing rather than "day NaN".
 */
export function calendarAt(
  tick: number,
  ticksPerDay: number,
  daysPerSeason: number,
): Calendar | null {
  if (!Number.isFinite(tick) || !(ticksPerDay > 0) || !(daysPerSeason > 0)) return null;
  if (!Number.isFinite(ticksPerDay) || !Number.isFinite(daysPerSeason)) return null;
  return {
    day: Math.floor(tick / ticksPerDay) + 1,
    season: seasonAt(phaseOf(tick, ticksPerDay * daysPerSeason)),
    night: phaseOf(tick, ticksPerDay) >= 0.5,
  };
}

export function describeCalendar(c: Calendar): string {
  return `day ${c.day.toLocaleString("en-US")} · ${c.season}${c.night ? " · night" : ""}`;
}
