/**
 * EventFeed.tsx — the plain-language chronicle of the world (Living World §"Humanized
 * default UI"; `docs/plans/phase-7-society-plan.md` Task 8).
 *
 * The sim has always written events — `birth:`, `kill:`, `nest:`, `extinct` — and until
 * now the only consumer pulled out extinction ticks for the timeline and dropped the
 * rest. So the world was telling a story that nothing narrated. This is the narrator.
 *
 * The sentences come from `./narrate` (pure, unit-tested); this file is only the shell.
 * Time is measured in ticks, never wall-clock — a wall-clock stamp is meaningless
 * across an offline catch-up boundary, and `realTime` is not sim state (AGENTS.md).
 *
 * An entry about a bloodline that may still be alive is a button: it asks the worker for
 * the line's eldest living member, then inspects and follows it, and spotlights the
 * bloodline on the canvas (everyone else dims) until cleared.
 *
 * Chrome only: reads `stats.events`, which the worker rebuilds whole on the stats
 * cadence, so there is no accumulation or dedupe to get wrong here.
 */

import { useSimStore } from "@store/useSimStore";
import { lineageHue } from "@worker/lineageHue";
import { bloodlineName, narrate } from "./narrate";

/** The colour dot that ties an entry to what the player can see on the canvas. */
function HueDot({ hue }: { hue: number }): React.ReactElement {
  if (hue < 0) {
    return <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[var(--fg-mute)]" />;
  }
  return (
    <span
      className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
      style={{ backgroundColor: `hsl(${hue} 70% 60%)` }}
    />
  );
}

export function EventFeed(): React.ReactElement {
  const events = useSimStore((s) => s.stats?.events);
  const scienceMode = useSimStore((s) => s.scienceMode);
  const locateLineage = useSimStore((s) => s.locateLineage);
  const lineageGone = useSimStore((s) => s.lineageGone);
  const spotlight = useSimStore((s) => s.spotlight);
  const clearSpotlight = useSimStore((s) => s.clearSpotlight);

  // Newest first: a feed is read from the top, and the latest drama is the point.
  const shown = events ? events.slice().reverse() : [];

  return (
    <div className="panel p-3">
      <div className="mb-2 flex items-center justify-between text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
        <span>chronicle</span>
        {spotlight !== null && (
          <button
            type="button"
            className="flex items-center gap-1.5 rounded px-1 normal-case tracking-normal text-[var(--fg-dim)] hover:bg-white/5"
            title="Stop highlighting this bloodline (Esc)"
            onClick={clearSpotlight}
          >
            <HueDot hue={lineageHue(spotlight)} />
            {bloodlineName(spotlight)} highlighted ✕
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="py-2 text-[11px] leading-relaxed text-[var(--fg-mute)]">
          Nothing notable yet. Births and deaths happen constantly — this records the turning
          points.
        </p>
      ) : (
        <ul className="max-h-56 space-y-2 overflow-y-auto pr-1">
          {shown.map((e) => {
            const body = (
              <>
                <HueDot hue={e.hue} />
                <div className="min-w-0">
                  <div className="text-[11px] leading-snug text-[var(--fg-dim)]">{narrate(e)}</div>
                  <div className="tabular text-[9px] uppercase tracking-wider text-[var(--fg-mute)]">
                    tick {e.tick.toLocaleString("en-US")}
                    {/* Raw lineage ids are exactly what a researcher wants and exactly what a
                        newcomer cannot use — so they ride along only in science mode. */}
                    {scienceMode && e.lineage >= 0 && ` · lineage #${e.lineage}`}
                    {lineageGone === e.lineage && e.lineage >= 0 && " · none left alive"}
                  </div>
                </div>
              </>
            );
            const findable = e.lineage >= 0 && e.kind !== "extinction";
            return (
              <li key={e.key}>
                {findable ? (
                  <button
                    type="button"
                    className="-mx-1 flex w-full gap-2 rounded px-1 text-left hover:bg-white/5 focus-visible:bg-white/5"
                    title="Find and follow a living member of this bloodline, and highlight the rest of it"
                    aria-pressed={spotlight === e.lineage}
                    onClick={() => locateLineage(e.lineage)}
                  >
                    {body}
                  </button>
                ) : (
                  <div className="flex gap-2">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
