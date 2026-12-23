/**
 * Tour.tsx — the hands-free tour: visits one notable creature after another and says why
 * it is worth watching. It ends the moment the visitor takes over (drag, click, Esc).
 */

import { latestFrame, useSimStore } from "@store/useSimStore";
import { lineageHue } from "@worker/lineageHue";
import { useEffect, useRef, useState } from "react";
import { bloodlineName } from "./narrate";
import { nextStop, type TourStop, tourStops } from "./tourStops";
import { closeUpView } from "./view";

/** How long the camera stays with one creature. */
const STOP_MS = 14_000;
/** The pause after a watched creature dies, so its death note can be read. */
const AFTER_DEATH_MS = 3_000;

export function Tour(): React.ReactElement | null {
  const touring = useSimStore((s) => s.touring);
  const followId = useSimStore((s) => s.followId);
  const [stop, setStop] = useState<TourStop | null>(null);
  const turn = useRef(0);

  useEffect(() => {
    if (!touring) {
      setStop(null);
      return;
    }
    const visit = (): void => {
      const frame = latestFrame.current;
      const { stats, followId: last, tourTo, setTouring } = useSimStore.getState();
      const next =
        frame === null
          ? null
          : nextStop(tourStops(frame.creatures, stats?.notables ?? null), turn.current, last);
      if (next === null) {
        setTouring(false); // nobody left to watch
        return;
      }
      turn.current = next.turn;
      setStop(next.stop);
      tourTo(next.stop.id);
    };
    if (stop === null) {
      closeUpView();
      visit();
      return;
    }
    // Re-armed on every change of `followId`: a full stay with a living creature, a short
    // one once the canvas has released a dead one.
    const t = setInterval(visit, followId === null ? AFTER_DEATH_MS : STOP_MS);
    return () => clearInterval(t);
  }, [touring, followId, stop]);

  if (!touring || stop === null) return null;
  return (
    <div className="pointer-events-none absolute bottom-64 left-1/2 z-10 -translate-x-1/2 sm:bottom-40">
      <div className="panel pointer-events-auto flex items-center gap-2 whitespace-nowrap px-4 py-2 text-xs text-[var(--fg)]">
        <span
          aria-hidden
          className="inline-block h-2 w-2 shrink-0 rounded-full"
          style={{ background: `hsl(${lineageHue(stop.lineage)} 70% 60%)` }}
        />
        <span>
          {stop.why} · {bloodlineName(stop.lineage)}
        </span>
        <button
          type="button"
          onClick={() => useSimStore.getState().setTouring(false)}
          className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)] hover:text-[var(--fg)]"
          title="End the tour (T)"
        >
          stop
        </button>
      </div>
    </div>
  );
}
