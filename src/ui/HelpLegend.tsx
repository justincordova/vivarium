/**
 * HelpLegend.tsx — the always-available legend + controls help (UI overhaul,
 * SPEC.md §Player Experience). A newcomer's core problem is "I don't know what I'm
 * looking at"; this decodes the genome-derived visual language and lists the controls,
 * and unlike the one-shot onboarding fade it is reopenable at any time.
 *
 * Chrome only: pure presentation, reads/writes no sim state.
 */

import { SHORTCUT_HELP } from "./shortcuts";

/** One legend row: a small swatch/marker + what that visual encodes. */
function LegendRow({
  marker,
  label,
  meaning,
}: {
  marker: React.ReactNode;
  label: string;
  meaning: string;
}): React.ReactElement {
  return (
    <div className="flex items-center gap-2.5 py-1">
      <div className="flex h-6 w-6 shrink-0 items-center justify-center">{marker}</div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-[var(--fg)]">{label}</div>
        <div className="text-[10px] leading-tight text-[var(--fg-mute)]">{meaning}</div>
      </div>
    </div>
  );
}

export function HelpLegend({
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (update: (open: boolean) => boolean) => void;
}): React.ReactElement {
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="panel btn-ghost absolute right-4 top-4 z-20 flex h-8 w-8 items-center justify-center text-sm font-semibold"
        title={open ? "Close legend & help" : "What am I looking at? (legend & controls)"}
        aria-label="legend and help"
        aria-expanded={open}
        aria-controls="help-legend"
      >
        ?
      </button>

      {open && (
        <section
          id="help-legend"
          aria-label="legend and help"
          className="panel absolute right-4 top-14 z-20 max-h-[80vh] w-64 overflow-y-auto p-4"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="display text-sm text-[var(--fg)]">What you're seeing</span>
            <button
              type="button"
              onClick={() => setOpen(() => false)}
              className="text-[var(--fg-mute)] hover:text-[var(--fg)]"
              aria-label="close"
            >
              ✕
            </button>
          </div>

          <p className="mb-3 text-[11px] leading-relaxed text-[var(--fg-dim)]">
            Every creature's look is grown from its genes — nothing is hand-designed. So the picture
            is data: read it to know who's who.
          </p>

          <div className="border-t border-[rgb(var(--panel-border)/0.12)] pt-2">
            <LegendRow
              marker={
                <span
                  className="h-3.5 w-3.5 rounded-full"
                  style={{
                    background: "conic-gradient(from 0deg, #f87171, #22d3ee, #a3e635, #f87171)",
                  }}
                />
              }
              label="Color (hue)"
              meaning="An inherited colour gene — relatives look alike, and it drifts over generations."
            />
            <LegendRow
              marker={<span className="h-3.5 w-4 rounded-full bg-[var(--accent)]" />}
              label="Plump body"
              meaning="Herbivore (plant-eater). Leaner bodies are hunters."
            />
            <LegendRow
              marker={<span className="text-[var(--fg-dim)]">▲</span>}
              label="Back plates"
              meaning="Armor — dorsal plates for defense."
            />
            <LegendRow
              marker={<span className="text-[rgb(245_240_120)]">●</span>}
              label="Flank spots"
              meaning="Toxicity — bright warning markings."
            />
            <LegendRow
              marker={<span className="text-[var(--fg-dim)]">╫</span>}
              label="More legs"
              meaning="Faster creatures — longer legs and tail."
            />
            <LegendRow
              marker={<span className="h-3.5 w-3.5 rounded-full bg-[var(--fg-mute)] opacity-40" />}
              label="Washed-out"
              meaning="Starving — low on energy."
            />
            <LegendRow
              marker={<span className="h-3.5 w-3.5 rounded-full border border-[var(--fg-mute)]" />}
              label="Outline ring"
              meaning="Age — older creatures ring brighter."
            />
            <LegendRow
              marker={<span className="h-1.5 w-1.5 rounded-full bg-[hsl(130_30%_42%)]" />}
              label="Small green dots"
              meaning="Plants — the main food. They spread, age and evolve tougher or more nourishing forms."
            />
            <LegendRow
              marker={<span className="inline-block h-2.5 w-2.5 rotate-45 bg-[hsl(28_18%_46%)]" />}
              label="Brown diamond"
              meaning="A corpse — a dead creature. It holds energy scavengers can eat before it decays into the soil."
            />
            <LegendRow
              marker={
                <span className="flex h-3.5 w-4 overflow-hidden rounded-sm">
                  <span className="h-full w-1/5 bg-[rgb(28_66_96)]" />
                  <span className="h-full w-1/5 bg-[rgb(44_70_48)]" />
                  <span className="h-full w-1/5 bg-[rgb(30_52_38)]" />
                  <span className="h-full w-1/5 bg-[rgb(78_68_48)]" />
                  <span className="h-full w-1/5 bg-[rgb(56_58_64)]" />
                </span>
              }
              label="The land"
              meaning="Blue water, green grass, darker forest, tan barren, gray rock — each grows food and slows movement differently. The whole map dims at night."
            />
            <LegendRow
              marker={
                <span
                  className="h-3.5 w-3.5 rounded-full opacity-70"
                  style={{
                    background:
                      "conic-gradient(from 90deg, hsl(10 55% 50%), hsl(140 55% 50%), hsl(260 55% 50%), hsl(10 55% 50%))",
                  }}
                />
              }
              label="Nests"
              meaning="Homes built by a bloodline, in that bloodline's colour. Kin cluster around them and shelter to save energy — packs and territories emerge here."
            />
            <LegendRow
              marker={<span className="h-3.5 w-3.5 rounded-full border border-[rgb(255_120_96)]" />}
              label="Expanding ring"
              meaning="Something just happened there — warm red for a kill, cool green for a birth."
            />
            <LegendRow
              marker={
                <span className="h-3.5 w-3.5 rounded-full border border-dashed border-white/80" />
              }
              label="Dashed ring"
              meaning="The creature you have selected, so you can find it again in a crowd."
            />
          </div>

          <div className="mt-3 border-t border-[rgb(var(--panel-border)/0.12)] pt-2">
            <div className="mb-1 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
              the chronicle
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--fg-dim)]">
              The panel on the right records the turning points — a bloodline booming, dying out, or
              founding a home. Each bloodline has a colour of its own, shared by its nests; click an
              entry to follow its eldest living member and fade everyone else. Turn on{" "}
              <span className="text-[var(--fg)]">science mode</span> in the controls for the charts,
              diversity readouts and raw lineage ids.
            </p>
          </div>

          <div className="mt-3 border-t border-[rgb(var(--panel-border)/0.12)] pt-2">
            <div className="mb-1 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
              controls
            </div>
            <ul className="space-y-1 text-[11px] text-[var(--fg-dim)]">
              <li>
                <span className="text-[var(--fg)]">Click</span> a creature — see what it is, how
                it's faring and what it spends its time on; “read its genome” opens the genes behind
                that
              </li>
              <li>
                <span className="text-[var(--fg)]">Drag</span> — pan the view
              </li>
              <li>
                <span className="text-[var(--fg)]">Scroll</span>, pinch, or the +/− buttons — zoom
              </li>
              <li>
                <span className="text-[var(--fg)]">Tools</span> (top) — spawn, delete, or move water
              </li>
            </ul>
          </div>

          <div className="mt-3 border-t border-[rgb(var(--panel-border)/0.12)] pt-2">
            <div className="mb-1 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
              keyboard
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
              {SHORTCUT_HELP.map((row) => (
                <div key={row.keys} className="contents">
                  <dt className="tabular whitespace-nowrap text-[var(--fg)]">{row.keys}</dt>
                  <dd className="text-[var(--fg-dim)]">{row.does}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      )}
    </>
  );
}
