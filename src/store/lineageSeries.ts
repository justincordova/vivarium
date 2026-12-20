/**
 * lineageSeries.ts — the speciation chart's data, derived from raw per-lineage counts.
 *
 * The window keeps EVERY lineage's population at every sample, and only the plotted
 * view is cut down to the biggest few. Storing just each sample's top few instead would
 * make a lineage that was 7th at one sample and 5th at the next read as 0 in between —
 * a band dropping to nothing while the lineage was alive the whole time.
 */

/** One stats sample: the tick and every living lineage's population at it. */
export interface LineageSample {
  tick: number;
  population: Readonly<Record<number, number>>;
}

/** One chart row: a tick plus the population of each plotted lineage (`l<root>`). */
export interface LineagePoint {
  tick: number;
  [lineageKey: string]: number;
}

/**
 * The `limit` lineages with the highest PEAK population across `samples` (peak, not the
 * latest sample, so a lineage that dominated the window and just died keeps its band),
 * and every sample as a row with each of them filled in (absent ⇒ 0, so Recharts draws
 * no gaps). Ties keep the lower root first so the band order never flickers.
 */
export function lineageSeries(
  samples: readonly LineageSample[],
  limit: number,
): { points: LineagePoint[]; plotted: number[] } {
  const peak = new Map<number, number>();
  for (const s of samples) {
    for (const key of Object.keys(s.population)) {
      const root = Number(key);
      const n = s.population[root] ?? 0;
      if (n > (peak.get(root) ?? 0)) peak.set(root, n);
    }
  }
  const plotted = Array.from(peak.keys())
    .sort((a, b) => (peak.get(b) ?? 0) - (peak.get(a) ?? 0) || a - b)
    .slice(0, Math.max(0, limit));
  const points = samples.map((s) => {
    const row: LineagePoint = { tick: s.tick };
    for (const root of plotted) row[`l${root}`] = s.population[root] ?? 0;
    return row;
  });
  return { points, plotted };
}
