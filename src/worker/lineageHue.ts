/**
 * lineageHue.ts — the one display hue for a founder-lineage root. Nests, event-feed
 * dots, and the science-mode lineage chart all key a lineage to this hue, so "the amber
 * lineage" names the same thing everywhere. Display-only; never read by `tick()`.
 */

/** Stable display hue (0..360) for a lineage root id — a cheap integer hash. */
export function lineageHue(lineage: number): number {
  // Mix the bits so adjacent ids get distinct hues.
  const h = Math.imul(lineage ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  return (h % 360000) / 1000;
}
