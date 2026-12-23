/**
 * tourStops.ts — where the hands-free tour goes next. Pure: a list of creatures worth watching
 * drawn from the current frame, and a rule for stepping through it.
 */

import type { CreatureFrame, Notables } from "@worker/protocol";

export interface TourStop {
  id: number;
  lineage: number;
  /** Why this creature is worth a look, in plain words. */
  why: string;
}

/** Diet above which a creature lives on meat more than plants. */
const HUNTER_DIET = 0.5;

/** The creatures worth visiting right now, in tour order. Only living ones are listed. */
export function tourStops(c: CreatureFrame, notables: Notables | null): TourStop[] {
  const stops: TourStop[] = [];
  const add = (index: number, why: string): void => {
    if (index < 0) return;
    stops.push({ id: c.ids[index] as number, lineage: c.lineage[index] as number, why });
  };
  const best = (score: (i: number) => number): number => {
    let at = -1;
    let top = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < c.count; i++) {
      const s = score(i);
      if (s > top) {
        top = s;
        at = i;
      }
    }
    return at;
  };
  const indexOf = (id: number | undefined): number =>
    id === undefined ? -1 : c.ids.subarray(0, c.count).indexOf(id);

  add(indexOf(notables?.eldest?.id), "the eldest creature alive");
  add(
    best((i) => c.size[i] as number),
    "the biggest body in the world",
  );
  add(indexOf(notables?.prolific?.id), "the parent with the most living children");
  add(
    best((i) => c.speed[i] as number),
    "the one built for speed",
  );
  const hunter = best((i) => c.diet[i] as number);
  if (hunter >= 0 && (c.diet[hunter] as number) > HUNTER_DIET)
    add(hunter, "the keenest meat-eater");
  add(
    best((i) => -(c.age[i] as number)),
    "the newest arrival",
  );
  return stops;
}

/**
 * The stop to visit at `turn`, passing over the creature just watched (one creature is
 * often both eldest and biggest). `turn` is where to resume from afterwards.
 */
export function nextStop(
  stops: readonly TourStop[],
  turn: number,
  lastId: number | null,
): { stop: TourStop; turn: number } | null {
  for (let i = 0; i < stops.length; i++) {
    const at = (turn + i) % stops.length;
    const stop = stops[at] as TourStop;
    if (stop.id !== lastId || stops.every((s) => s.id === lastId)) return { stop, turn: at + 1 };
  }
  return null;
}
