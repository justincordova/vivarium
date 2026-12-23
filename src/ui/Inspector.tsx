/**
 * Inspector.tsx — the creature inspector (Task 3.2). Click a creature → its
 * genome (one expressed value per gene by default), a brain summary (enable density),
 * vitals, and lineage id. Trait genes are live-editable: dragging a field dispatches
 * `editGenome`, and the change is visible in the world next tick (DoD: "click a
 * creature and reads its genome"; "edits genomes live").
 *
 * The genome is diploid (two alleles per gene, expressed as their mean). By default the
 * inspector shows ONE slider per gene — the expressed value — and dragging it moves both
 * alleles together. A "show alleles" toggle reveals the two per-homolog sliders for users
 * who want to set heterozygous genotypes. Nothing is hidden, just tucked behind a toggle.
 *
 * Themed (soft-organic) chrome, monospace numbers (SPEC.md §Visual Design).
 */

import { INFLUENCE_COST_DELETE, INFLUENCE_COST_SPAWN } from "@sim/constants";
import { TRAIT_GENES, TRAIT_RANGE, type TraitGene } from "@sim/genetics";
import type { Creature } from "@sim/types";
import { useSimStore } from "@store/useSimStore";
import { lineageHue } from "@worker/lineageHue";
import { useState } from "react";
import {
  describeBehavior,
  describeCondition,
  describeDeath,
  describeKind,
  familyLine,
} from "./narrate";

function num(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * Plain-language names for the genome rows, so a newcomer reads "sense range" instead of
 * the raw "senseRadius" camelCase key. Any gene not listed falls back to its raw key.
 */
const GENE_LABELS: Record<string, string> = {
  size: "size",
  speed: "speed",
  senseRadius: "sense range",
  metabolism: "metabolism",
  aggression: "aggression",
  diet: "diet (plant↔meat)",
  armor: "armor",
  toxicity: "toxicity",
  offspringInvestment: "offspring investment",
  matingThreshold: "mating threshold",
  maxLifespan: "lifespan",
  digestionEfficiency: "digestion",
  hue: "color",
};
/** Genes that are inherited and mutate but that nothing in the simulation reads yet. */
const INERT_GENES: ReadonlySet<TraitGene> = new Set(["circadian", "nightVision", "sociality"]);
const SHOWN_GENES = (TRAIT_GENES as readonly TraitGene[]).filter((g) => !INERT_GENES.has(g));
function geneLabel(gene: string): string {
  return GENE_LABELS[gene] ?? gene;
}

/** Enable density = fraction of brain arrows enabled on either homolog (dominant-OR). */
function enableDensity(c: Creature): number {
  const a = c.genome.enabledA;
  const b = c.genome.enabledB;
  let on = 0;
  for (let i = 0; i < a.length; i++) if ((a[i] as number) | (b[i] as number)) on++;
  return a.length === 0 ? 0 : on / a.length;
}

/**
 * One editable trait-gene row. By default a single slider drives the EXPRESSED value
 * (dragging it sets both alleles to that value). When `showAlleles` is on, the two
 * per-homolog sliders are shown instead, so a heterozygous genotype can be set.
 */
function GeneRow({
  creature,
  gene,
  showAlleles,
  disabled,
}: {
  creature: Creature;
  gene: TraitGene | "hue";
  showAlleles: boolean;
  disabled: boolean;
}): React.ReactElement {
  const editGenome = useSimStore((s) => s.editGenome);
  // Hue wraps mod 360 in the worker, so cap the slider at 359 — a max of 360 would
  // store as 0 and make the control snap back, fighting the user.
  const [lo, hi] = gene === "hue" ? [0, 359] : TRAIT_RANGE[gene as TraitGene];
  const allele = creature.genome[gene] as [number, number];
  const expressed = (allele[0] + allele[1]) / 2;
  const step = (hi - lo) / 200;

  const edit = (allele: 0 | 1 | "both", value: number): void => {
    editGenome(creature.id, { kind: "trait", gene, allele, value });
  };
  // Setting the expressed value moves both homologs to it (a homozygous edit) so the
  // single slider reads as "the value this creature expresses". One message, so the
  // world never runs a tick with only one homolog moved.
  const editExpressed = (value: number): void => edit("both", value);

  return (
    <div className="py-1">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">
          {geneLabel(gene)}
        </span>
        <span className="tabular text-[11px] text-[var(--fg-dim)]">{num(expressed)}</span>
      </div>
      {showAlleles ? (
        // Alleles stacked full-width — two sliders side-by-side in a 288px panel squished
        // them illegibly. Each homolog gets the whole row.
        <div className="flex flex-col gap-1">
          {[0, 1].map((i) => (
            <input
              key={i}
              type="range"
              min={lo}
              max={hi}
              step={step}
              value={allele[i as 0 | 1]}
              onChange={(e) => edit(i as 0 | 1, Number(e.target.value))}
              disabled={disabled}
              className="slider w-full disabled:opacity-40"
              aria-label={`${geneLabel(gene)} allele ${i}`}
            />
          ))}
        </div>
      ) : (
        <input
          type="range"
          min={lo}
          max={hi}
          step={step}
          value={expressed}
          onChange={(e) => editExpressed(Number(e.target.value))}
          disabled={disabled}
          className="slider w-full disabled:opacity-40"
          aria-label={`${geneLabel(gene)} value`}
        />
      )}
    </div>
  );
}

export function Inspector(): React.ReactElement | null {
  const inspected = useSimStore((s) => s.inspected);
  const caps = useSimStore((s) => s.inspectedCaps);
  const family = useSimStore((s) => s.inspectedFamily);
  const spotlight = useSimStore((s) => s.spotlight);
  const spotlightLineage = useSimStore((s) => s.spotlightLineage);
  const clearSpotlight = useSimStore((s) => s.clearSpotlight);
  const goneAt = useSimStore((s) => s.inspectedGoneAt);
  const terrarium = useSimStore((s) => s.terrarium);
  const influence = useSimStore((s) => s.stats?.influence ?? 0);
  const clear = useSimStore((s) => s.clearInspected);
  const followId = useSimStore((s) => s.followId);
  const setFollow = useSimStore((s) => s.setFollow);
  const remove = useSimStore((s) => s.remove);
  const clone = useSimStore((s) => s.clone);
  const cause = useSimStore((s) => s.deathCause);
  const scienceMode = useSimStore((s) => s.scienceMode);
  const [showAlleles, setShowAlleles] = useState(false);
  // null = the reader has not chosen, so follow the mode (science mode opens it).
  const [genomeChoice, setGenomeChoice] = useState<boolean | null>(null);
  const showGenome = genomeChoice ?? scienceMode;
  if (inspected === null) return null;

  const following = followId === inspected.id;
  const gone = goneAt !== null;
  const highlighted = family !== null && spotlight === family.lineage;

  return (
    <div className="panel w-72 shrink-0 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-widest text-[var(--fg-dim)]">
          {/* The raw id is a database key, not an identity — it leads only in science mode. */}
          {scienceMode ? `creature #${inspected.id}` : "this creature"}
        </span>
        <button
          type="button"
          onClick={clear}
          className="text-[var(--fg-mute)] hover:text-[var(--fg)]"
          aria-label="close inspector"
        >
          ✕
        </button>
      </div>

      {/* Epilogue: the card outlives its creature so the visitor learns what became of it,
          instead of the readout silently freezing on a dead animal. */}
      {gone && (
        <p className="mb-2 rounded bg-[rgb(var(--panel-border)/0.1)] px-2 py-1.5 text-[11px] leading-snug text-[var(--fg-dim)]">
          {describeDeath(cause)} at tick {num(goneAt, 0)}, aged about {num(inspected.age, 0)} ticks.
          This is how it was last seen.
        </p>
      )}

      {/* The card: what it is, how it's doing, what it does. */}
      <div className={`mb-2.5 space-y-0.5 ${gone ? "opacity-60" : ""}`}>
        <p className="text-[13px] leading-snug text-[var(--fg)]">{describeKind(inspected)}</p>
        <p className="text-[11px] leading-snug text-[var(--fg-dim)]">
          {caps !== null && describeCondition(inspected, caps)}
        </p>
        <p className="text-[11px] leading-snug text-[var(--fg-dim)]">
          {describeBehavior(inspected)}
        </p>
        {/* Ticks, not generations. `Creature.age` increments once per tick, so "10,580
            generations old" — which is what calling this a generation produced — is
            absurd for a single animal. The world's age is loosely called a generation
            elsewhere; an individual's is not. */}
        <p className="text-[10px] uppercase tracking-wider text-[var(--fg-mute)]">
          {inspected.parentId === null ? "a founder" : "born here"} · {num(inspected.age, 0)} ticks
          old
        </p>
        {family !== null && !gone && (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <p className="text-[11px] leading-snug text-[var(--fg-dim)]">{familyLine(family)}</p>
            <button
              type="button"
              onClick={() => (highlighted ? clearSpotlight() : spotlightLineage(family.lineage))}
              aria-pressed={highlighted}
              className="flex shrink-0 items-center gap-1 text-[10px] uppercase tracking-wide text-[var(--fg-mute)] hover:text-[var(--fg)]"
              title="fade every creature outside this bloodline"
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: `hsl(${lineageHue(family.lineage)} 70% 60%)` }}
              />
              {highlighted ? "unhighlight" : "highlight kin"}
            </button>
          </div>
        )}
      </div>

      {/* Raw vitals: the same facts the card states in prose, for anyone who wants the
          numbers. Lineage ids and brain enable-density are instrument readouts. */}
      {scienceMode && (
        <div className="mb-2 grid grid-cols-2 gap-x-4 gap-y-0.5">
          <Vital label="age" value={num(inspected.age, 0)} />
          <Vital label="energy" value={ofCap(inspected.energy, caps?.energy)} />
          <Vital label="hydration" value={ofCap(inspected.hydration, caps?.hydration)} />
          <Vital label="health" value={ofCap(inspected.health, caps?.health)} />
          <Vital
            label="parent"
            value={inspected.parentId === null ? "founder" : `#${inspected.parentId}`}
          />
          <Vital label="brain on" value={`${num(enableDensity(inspected) * 100, 0)}%`} />
        </div>
      )}

      <div className={`mb-1 flex gap-1 ${gone ? "hidden" : ""}`}>
        <button
          type="button"
          onClick={() => setFollow(following ? null : inspected.id)}
          className={`flex-1 rounded px-2 py-1 text-[11px] transition-colors ${
            following
              ? "bg-[var(--accent)] font-medium text-[var(--accent-ink)]"
              : "bg-[rgb(var(--panel-border)/0.12)] text-[var(--fg-dim)] hover:bg-[rgb(var(--panel-border)/0.2)]"
          }`}
        >
          {following ? "following" : "follow"}
        </button>
        <button
          type="button"
          onClick={() => clone(inspected.id)}
          disabled={terrarium && influence < INFLUENCE_COST_SPAWN}
          title={`place a genetic copy beside it${terrarium ? ` · costs ${INFLUENCE_COST_SPAWN} influence` : ""}`}
          className="flex-1 rounded disabled:opacity-40 bg-[rgb(var(--panel-border)/0.12)] px-2 py-1 text-[11px] text-[var(--fg-dim)] transition-colors hover:bg-[rgb(var(--panel-border)/0.2)]"
        >
          {terrarium ? `clone · ${INFLUENCE_COST_SPAWN}` : "clone"}
        </button>
        <button
          type="button"
          // No optimistic close: the worker may refuse (Terrarium budget, or the creature
          // already died), and a real removal arrives as the card's epilogue.
          onClick={() => remove(inspected.id)}
          disabled={terrarium && influence < INFLUENCE_COST_DELETE}
          title={terrarium ? `costs ${INFLUENCE_COST_DELETE} influence` : undefined}
          className="flex-1 rounded disabled:opacity-40 bg-[rgb(var(--panel-border)/0.12)] px-2 py-1 text-[11px] text-[var(--fg-dim)] transition-colors hover:bg-[color-mix(in_srgb,var(--danger)_35%,transparent)] hover:text-[var(--danger)]"
        >
          {terrarium ? `delete · ${INFLUENCE_COST_DELETE}` : "delete"}
        </button>
      </div>

      {/* The genome. Collapsed by default: reading a genome is a headline promise of the
          project (SPEC §Goals), so it stays one click away and is never removed — but
          sixteen sliders should not be the first thing a newcomer meets. Science mode
          opens it by default, since that is the whole reason to be in science mode; the
          toggle still lets the reader fold it away there. */}
      <div className="mt-2 border-t border-[rgb(var(--panel-border)/0.12)] pt-2">
        <div className="mb-1 flex items-baseline justify-between">
          <button
            type="button"
            onClick={() => setGenomeChoice(!showGenome)}
            className="text-[10px] uppercase tracking-widest text-[var(--fg-mute)] hover:text-[var(--fg)]"
            aria-expanded={showGenome}
          >
            {showGenome ? "▾ genome" : "▸ read its genome"}
          </button>
          {showGenome && scienceMode && (
            <button
              type="button"
              onClick={() => setShowAlleles((v) => !v)}
              className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)] hover:text-[var(--fg)]"
              aria-pressed={showAlleles}
            >
              {showAlleles ? "hide alleles" : "show alleles"}
            </button>
          )}
        </div>
        {showGenome && (
          <>
            {terrarium && !gone && (
              <p className="py-1 text-[10px] text-[var(--fg-mute)]">
                Genes can't be edited in terrarium mode.
              </p>
            )}
            {SHOWN_GENES.map((g) => (
              <GeneRow
                key={g}
                creature={inspected}
                gene={g}
                showAlleles={showAlleles && scienceMode}
                disabled={gone || terrarium}
              />
            ))}
            <GeneRow
              creature={inspected}
              gene="hue"
              showAlleles={showAlleles && scienceMode}
              disabled={gone || terrarium}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** "119 / 200" — a vital against its own capacity, which scales with the genes. */
function ofCap(value: number, cap: number | undefined): string {
  return cap === undefined ? num(value, 0) : `${num(value, 0)} / ${num(cap, 0)}`;
}

function Vital({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">{label}</span>
      <span className="tabular text-xs text-[var(--fg)]">{value}</span>
    </div>
  );
}
