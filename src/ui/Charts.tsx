/**
 * Charts.tsx — always-visible population + trait-distribution charts (Task 3.6).
 *
 * SPEC.md §Visual Design: "Charts first-class and always visible"; §Player
 * Experience: information is the reward. The population line reads the predator–prey
 * oscillation (the DoD's headline signal); the trait histogram shows a gene's
 * distribution over the current population from the worker's fixed-domain `TraitBins`.
 *
 * Soft-organic chrome (docs/designs/soft-organic-ui.md): warm aqua/lime series on the
 * dark panel, token-driven axes. NO chart animation — the only thing that moves is the
 * simulation (SPEC.md §Visual Design).
 */

import { useSimStore } from "@store/useSimStore";
import { lineageHue } from "@worker/lineageHue";
import { useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";

const AXIS = { fontSize: 9, fontFamily: "ui-monospace, Menlo, monospace", fill: "#6f8b80" };
const GRID = "#1a2823"; // softer than the panel text so the grid recedes behind the data
const ACCENT = "#5eeabe"; // primary series (warm aqua)
const ACCENT_2 = "#a7e86a"; // secondary series (lime)

const TRAIT_OPTIONS = ["size", "diet", "aggression", "speed", "armor", "toxicity"] as const;

/** Plain words for each end of a trait axis; "less diet" names nothing. */
function axisEnds(gene: string): [string, string] {
  return gene === "diet" ? ["plant-eaters", "meat-eaters"] : [`less ${gene}`, `more ${gene}`];
}

function LegendKey({ color, label }: { color: string; label: string }): React.ReactElement {
  return (
    <span className="flex items-center gap-1">
      <span aria-hidden="true" className="inline-block h-0.5 w-2.5" style={{ background: color }} />
      {label}
    </span>
  );
}

function PopulationChart(): React.ReactElement {
  const popHistory = useSimStore((s) => s.popHistory);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
        <span>life over time</span>
        <span className="flex gap-2 normal-case tracking-normal">
          <LegendKey color={ACCENT} label="creatures" />
          <LegendKey color={ACCENT_2} label="species" />
        </span>
      </div>
      <ResponsiveContainer width="100%" height={92}>
        <LineChart data={popHistory} margin={{ top: 2, right: 4, bottom: 0, left: -6 }}>
          <CartesianGrid stroke={GRID} strokeDasharray="2 3" />
          <XAxis dataKey="tick" tick={AXIS} stroke={GRID} minTickGap={40} />
          <YAxis tick={AXIS} stroke={GRID} width={34} />
          <Line
            type="monotone"
            dataKey="population"
            stroke={ACCENT}
            dot={false}
            strokeWidth={1.5}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="species"
            stroke={ACCENT_2}
            dot={false}
            strokeWidth={1}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Lineage-population stacked area (Phase 5C.2) — the speciation view. Each band is a
 * founder-lineage root's live population over time, so diversification (bands
 * splitting), dominance turnover (a band swelling as another shrinks), and extinction
 * (a band vanishing) are all directly legible — speciation made viewable (the 5C gate)
 * without a heavyweight phylo tree. Each band wears its lineage's hue — the same hue as
 * its nests and its dot in the event feed — so a band can be matched to the world.
 */
function LineageChart(): React.ReactElement {
  const lineageHistory = useSimStore((s) => s.lineageHistory);
  const topLineages = useSimStore((s) => s.topLineages);
  return (
    <div>
      <div className="mb-1 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
        family lines
      </div>
      <ResponsiveContainer width="100%" height={82}>
        <AreaChart data={lineageHistory} margin={{ top: 2, right: 4, bottom: 0, left: -6 }}>
          <CartesianGrid stroke={GRID} strokeDasharray="2 3" />
          <XAxis dataKey="tick" tick={AXIS} stroke={GRID} minTickGap={40} />
          <YAxis tick={AXIS} stroke={GRID} width={34} />
          {topLineages.map((root) => (
            <Area
              key={root}
              type="monotone"
              dataKey={`l${root}`}
              stackId="lineages"
              stroke="none"
              fill={`hsl(${lineageHue(root)} 70% 60%)`}
              fillOpacity={0.85}
              isAnimationActive={false}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function TraitChart(): React.ReactElement {
  const stats = useSimStore((s) => s.stats);
  const [gene, setGene] = useState<string>("size");
  const bins = stats?.traits[gene];
  const data = (bins ?? []).map((count, i) => ({ bin: i, count }));

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
          who's out there
        </span>
        <select
          value={gene}
          onChange={(e) => setGene(e.target.value)}
          className="field tabular px-1.5 py-0.5 text-[10px] text-[var(--fg-dim)]"
          aria-label="trait gene"
        >
          {TRAIT_OPTIONS.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      </div>
      <ResponsiveContainer width="100%" height={72}>
        {/* No X-axis: the raw bin indices (2, 5, 8…) are meaningless to a player. The
            low→high hint below the bars conveys the axis direction in plain words. */}
        <BarChart data={data} margin={{ top: 2, right: 4, bottom: 0, left: -6 }}>
          <YAxis tick={AXIS} stroke={GRID} width={34} />
          <Bar dataKey="count" fill={ACCENT} fillOpacity={0.85} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
      <div className="mt-0.5 flex justify-between px-1 text-[9px] uppercase tracking-wider text-[var(--fg-mute)]">
        <span>{axisEnds(gene)[0]}</span>
        <span>{axisEnds(gene)[1]}</span>
      </div>
    </div>
  );
}

export function Charts(): React.ReactElement {
  return (
    <div className="panel w-72 shrink-0 space-y-3 p-3">
      <PopulationChart />
      <LineageChart />
      <TraitChart />
    </div>
  );
}
