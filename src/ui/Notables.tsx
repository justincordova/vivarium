/**
 * Notables.tsx — shortcuts into the world's standout lives: the eldest creature, the
 * biggest living family, the best-fed hunter, and the biggest bloodline. Clicking one
 * follows it, so a newcomer always has somewhere interesting to look without hunting for
 * it.
 */

import { useSimStore } from "@store/useSimStore";
import { lineageHue } from "@worker/lineageHue";
import { bloodlineName } from "./narrate";

/** The bloodline with the most living members (ties go to the lower root). */
export function biggestBloodline(
  population: Record<number, number>,
): { lineage: number; count: number } | null {
  let best: { lineage: number; count: number } | null = null;
  for (const [key, count] of Object.entries(population)) {
    const lineage = Number(key);
    if (count <= 0) continue;
    if (best === null || count > best.count || (count === best.count && lineage < best.lineage)) {
      best = { lineage, count };
    }
  }
  return best;
}

function Row({
  label,
  hue,
  detail,
  title,
  onClick,
}: {
  label: string;
  hue: number;
  detail: string;
  title: string;
  onClick: () => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="pointer-events-auto flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-[rgb(var(--panel-border)/0.12)]"
    >
      <span className="whitespace-nowrap text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">
        {label}
      </span>
      <span className="tabular flex items-center gap-1.5 whitespace-nowrap text-[11px] text-[var(--fg)]">
        <span
          aria-hidden
          className="inline-block h-2 w-2 shrink-0 rounded-full"
          style={{ background: `hsl(${hue} 70% 60%)` }}
        />
        {detail}
      </span>
    </button>
  );
}

export function Notables(): React.ReactElement | null {
  const stats = useSimStore((s) => s.stats);
  const inspect = useSimStore((s) => s.inspect);
  const setFollow = useSimStore((s) => s.setFollow);
  const locateLineage = useSimStore((s) => s.locateLineage);
  const spotlight = useSimStore((s) => s.spotlight);
  const clearSpotlight = useSimStore((s) => s.clearSpotlight);
  if (stats === null) return null;
  const { eldest, prolific, hunter } = stats.notables;
  const bloodline = biggestBloodline(stats.population);
  if (eldest === null && prolific === null && bloodline === null && spotlight === null) {
    return null;
  }
  const follow = (id: number): void => {
    inspect(id);
    setFollow(id);
  };
  return (
    <div
      className={`mt-3 border-t border-[rgb(var(--panel-border)/0.2)] pt-2 ${eldest === null && prolific === null && bloodline === null ? "md:hidden" : ""}`}
    >
      <div className="mb-1 text-[10px] font-medium uppercase tracking-widest text-[var(--fg-mute)]">
        notables
      </div>
      <div className="space-y-0.5">
        {eldest !== null && (
          <Row
            label="eldest"
            hue={lineageHue(eldest.lineage)}
            detail={`${eldest.value.toLocaleString("en-US")} ticks`}
            title="Follow the oldest creature alive"
            onClick={() => follow(eldest.id)}
          />
        )}
        {prolific !== null && (
          <Row
            label="family"
            hue={lineageHue(prolific.lineage)}
            detail={`${prolific.value} ${prolific.value === 1 ? "child" : "children"}`}
            title="Follow the creature with the most living children"
            onClick={() => follow(prolific.id)}
          />
        )}
        {hunter !== null && (
          <Row
            label="meat-eaters"
            hue={lineageHue(hunter.lineage)}
            detail={`${hunter.value} alive`}
            title="Follow the best-fed of the creatures that digest meat better than plants"
            onClick={() => follow(hunter.id)}
          />
        )}
        {bloodline !== null && (
          <Row
            label="bloodline"
            hue={lineageHue(bloodline.lineage)}
            detail={`${bloodlineName(bloodline.lineage)} · ${bloodline.count}`}
            title="Highlight the largest bloodline and follow its eldest member"
            onClick={() => locateLineage(bloodline.lineage)}
          />
        )}
        {spotlight !== null && (
          // Phones hide the chronicle, which carries the clear chip on wider screens.
          <div className="md:hidden">
            <Row
              label="highlighted"
              hue={lineageHue(spotlight)}
              detail={`${bloodlineName(spotlight)} ✕`}
              title="Stop highlighting this bloodline"
              onClick={clearSpotlight}
            />
          </div>
        )}
      </div>
    </div>
  );
}
