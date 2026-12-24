/**
 * App.tsx — the window shell. The canvas (the world) fills the screen; the chrome sits
 * in two scrollable docks (stats + controls left, inspector + chronicle right) plus the
 * toolbar and timeline, and mounts only once the world is live. The landing, catch-up
 * and "while you were away" overlays layer above it. All numbers are monospace.
 */

import { DAYS_PER_SEASON, TICKS_PER_DAY } from "@sim/constants";
import { useLabStore } from "@store/useLabStore";
import {
  isTransientError,
  type PersistErrorKind,
  startWorker,
  useSimStore,
} from "@store/useSimStore";
import { lazy, Suspense, useEffect, useState } from "react";
import { ControlPanel } from "./ControlPanel";
import { calendarAt, describeCalendar } from "./calendar";
import { EventFeed } from "./EventFeed";
import { HelpLegend } from "./HelpLegend";
import { Inspector } from "./Inspector";
import { Landing } from "./Landing";
import { Notables } from "./Notables";
import { narrate } from "./narrate";
import { SimCanvas } from "./SimCanvas";
import { useShortcuts } from "./shortcuts";
import { Timeline } from "./Timeline";
import { Toolbar } from "./Toolbar";
import { Tour } from "./Tour";

// Recharts is most of the bundle and the charts only appear in science mode, so the
// default (newcomer) view never pays to download it.
const Charts = lazy(() => import("./Charts").then((m) => ({ default: m.Charts })));
const Laboratory = lazy(() => import("./Laboratory").then((m) => ({ default: m.Laboratory })));

function fmt(n: number, digits = 0): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * A labelled monospace readout used across the HUD. `help` is a plain-language
 * explanation surfaced on hover — the HUD numbers are otherwise unexplained jargon
 * ("trait var", "novelty") that a newcomer has no way to interpret. The label carries
 * a dotted underline to signal it is hoverable. Hover never happens on a phone and a
 * keyboard can't reach a `title`, so the label is also a button that unfolds the same
 * explanation inline.
 */
function Stat({
  label,
  value,
  help,
}: {
  label: string;
  value: string;
  help: string;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-4">
        {/* Only the label re-enables pointer events, so the explanation is reachable while
            the rest of the HUD stays click-through to the canvas underneath. */}
        <button
          type="button"
          title={help}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="pointer-events-auto cursor-help text-[10px] uppercase tracking-wider text-[var(--fg-mute)] underline decoration-dotted decoration-[rgb(var(--panel-border)/0.35)] underline-offset-2"
        >
          {label}
        </button>
        <span className="tabular text-sm text-[var(--fg)]">{value}</span>
      </div>
      {open && (
        <p className="mb-1 mt-0.5 text-[11px] normal-case leading-snug text-[var(--fg-dim)]">
          {help}
        </p>
      )}
    </div>
  );
}

function Hud(): React.ReactElement {
  const stats = useSimStore((s) => s.stats);
  const scienceMode = useSimStore((s) => s.scienceMode);
  const terrarium = useSimStore((s) => s.terrarium);
  const ticksPerDay = useSimStore((s) => s.params.TICKS_PER_DAY ?? TICKS_PER_DAY);
  const daysPerSeason = useSimStore((s) => s.params.DAYS_PER_SEASON ?? DAYS_PER_SEASON);
  const pop = stats ? Object.values(stats.population).reduce((a, b) => a + b, 0) : 0;
  const calendar = stats ? calendarAt(stats.tick, ticksPerDay, daysPerSeason) : null;
  return (
    // The panel stays click-through (canvas underneath); individual stat labels opt back
    // into pointer events so their explanations can be opened.
    <div className="panel pointer-events-none w-52 p-3">
      <div className="mb-2 text-[10px] font-medium uppercase tracking-widest text-[var(--fg-mute)]">
        the world right now
      </div>
      <div className="space-y-1">
        <Stat
          label="age"
          value={fmt(stats?.tick ?? 0)}
          help="Sim time — how many ticks this world has lived (also called 'generation'). This is the world's own clock, not real-world time."
        />
        {calendar && (
          <Stat
            label="time"
            value={`day ${fmt(calendar.day)}`}
            help={`It is ${describeCalendar(calendar)}. Nights add no light, so plants stop growing and it turns colder; winters are colder still. A full year, winter to winter, lasts ${fmt(daysPerSeason)} days.`}
          />
        )}
        <Stat
          label="creatures"
          value={fmt(pop)}
          help="How many creatures are alive right now. Watch it rise and crash as predators and prey cycle."
        />
        <Stat
          label="groups"
          value={fmt(stats?.speciesCount ?? 0)}
          help="Separate breeding groups: creatures near enough to meet and alike enough to mate. Groups split when they drift apart, in genes or just in distance."
        />
        <Stat
          label="extinctions"
          value={fmt(stats?.extinctionEvents ?? 0)}
          help="How many bloodlines have died out completely over the last 20,000 ticks. A few is healthy turnover; a flood means the world is collapsing."
        />
        {/* Terrarium: the world's score. Only shown in the mode that is actually playing
            for it — otherwise it is a number with no stakes attached. */}
        {terrarium && (
          <Stat
            label="score"
            value={fmt(Math.round(stats?.score ?? 0))}
            help="How interesting your world is: swinging populations, genetic variety and many coexisting breeding groups all raise it; a flat, stagnant or collapsed world lowers it. Same measure the balance sweep ranks worlds by."
          />
        )}
        {/* Research readouts. `traitVariance` to four decimals and a novelty score are
            precise and unactionable to a newcomer — they are the instrument, not the
            world, so they wait behind the toggle. */}
        {scienceMode && (
          <>
            <Stat
              label="diversity"
              value={fmt(stats?.traitVariance ?? 0, 4)}
              help="How varied the creatures are. High = many different body plans; low = everyone's converging on one design."
            />
            <Stat
              label="new behavior"
              value={fmt(stats?.behaviorNovelty ?? 0, 3)}
              help="How much new behavior is appearing. Higher means creatures are still discovering new ways to live; near zero means the world has settled."
            />
          </>
        )}
      </div>
      <Notables />
    </div>
  );
}

/**
 * Bottom-left world label: which world this is (its creation seed, or "evolved world" for
 * a save that predates recorded origins) and, once it has been changed by hand, a marker
 * saying so. Reads the worker-reported origin, never the seed box — that holds the seed
 * for the NEXT new world and may not match the one running.
 */
function WorldLabel(): React.ReactElement {
  const origin = useSimStore((s) => s.origin);
  const detached = useSimStore((s) => s.detached);
  return (
    // Only where it clears the timeline; narrower screens show the seed in the controls.
    <div className="tabular pointer-events-none absolute bottom-4 left-4 hidden items-center gap-2 text-[10px] uppercase tracking-widest text-[var(--fg-mute)] [text-shadow:0_1px_2px_rgb(0_0_0/0.8)] xl:flex">
      <span>vivarium · {origin === null ? "evolved world" : `seed ${origin.seed}`}</span>
      {detached && (
        <span
          className="pointer-events-auto flex cursor-help items-center gap-1.5 text-[var(--fg-dim)]"
          title="You've changed this world by hand (a slider, an edit, or a spawn). Your changes are saved and the world keeps running — but a share link now only reproduces the original starting point, not what you've made. Export the world to a file to keep this exact state."
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-2)]" />
          hand-edited
        </span>
      )}
    </div>
  );
}

/**
 * Extinction / empty-world state. If every creature dies, the canvas would otherwise
 * go silently blank with no way back. This surfaces a calm panel that names what
 * happened and offers a one-click restart (re-seed the same world and resume). Gated on
 * proof that life *existed* (a prior nonzero population point) so it never flashes during
 * the first empty frame of a booting world.
 */
function ExtinctionOverlay(): React.ReactElement | null {
  const stats = useSimStore((s) => s.stats);
  const popHistory = useSimStore((s) => s.popHistory);
  const seed = useSimStore((s) => s.origin?.seed ?? s.seed);
  const setSeed = useSimStore((s) => s.setSeed);
  const reinit = useSimStore((s) => s.reinit);
  const play = useSimStore((s) => s.play);

  const pop = stats ? Object.values(stats.population).reduce((a, b) => a + b, 0) : 0;
  if (!stats || pop > 0) return null;
  // The live window alone forgets: it holds only the last few hundred samples, so a world
  // left dead long enough (or resumed already dead) would show no life in it. The
  // whole-run timeline remembers.
  const hadLife =
    popHistory.some((p) => p.population > 0) ||
    stats.timeline.extinctionTicks.length > 0 ||
    stats.timeline.points.some((p) => p.population > 0);
  if (!hadLife) return null;

  const restart = (): void => {
    // Advance the seed so the new world genuinely differs — re-seeding the same seed is
    // deterministic and would just replay the same run to the same extinction.
    setSeed(seed + 1);
    reinit();
    play();
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center">
      <div
        className="panel pointer-events-auto w-80 p-6 text-center"
        role="alertdialog"
        aria-labelledby="extinction-title"
      >
        <div className="mb-1 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
          the world fell silent
        </div>
        <div id="extinction-title" className="display mb-3 text-lg text-[var(--fg)]">
          Everything died out.
        </div>
        <p className="mb-5 text-[13px] leading-relaxed text-[var(--fg-dim)]">
          Every lineage in this world is gone. Evolution ran its course and the population collapsed
          to zero — it can't recover on its own.
        </p>
        <button
          type="button"
          onClick={restart}
          // biome-ignore lint/a11y/noAutofocus: an alertdialog must take focus to be announced
          autoFocus
          className="btn-accent w-full px-2 py-2 text-sm"
        >
          begin a new world
        </button>
        <p className="mt-3 text-[10px] uppercase tracking-wider text-[var(--fg-mute)]">
          or spawn creatures with the tools above
        </p>
      </div>
    </div>
  );
}

/**
 * The offline catch-up overlay (Phase 5A). A full-screen grayscale scrim shown only
 * while the worker replays owed ticks on reopen — the world underneath is hidden until
 * it has caught up, so the reveal is of the *current* world, not a stale one. Chrome
 * only: no saturated color (the world is the sole saturated element on screen).
 */
function CatchupOverlay(): React.ReactElement | null {
  const catchup = useSimStore((s) => s.catchup);
  if (catchup === null) return null;
  const pct = catchup.total > 0 ? Math.min(1, catchup.done / catchup.total) : 0;
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-[var(--bg)]/95 backdrop-blur-sm">
      <div className="w-72 px-2">
        <div className="mb-3 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
          while you were away
        </div>
        <div className="tabular mb-3 text-sm text-[var(--fg-dim)]">
          catching up · tick {fmt(catchup.done)}
        </div>
        {/* Thin progress rail (accent) — the moving number is the real feedback. */}
        <div className="h-px w-full bg-[rgb(var(--panel-border)/0.2)]">
          <div
            className="h-px bg-[var(--accent)] transition-[width] duration-150 ease-out"
            style={{ width: `${(pct * 100).toFixed(1)}%` }}
          />
        </div>
        <div className="tabular mt-2 text-right text-[10px] tracking-wider text-[var(--fg-mute)]">
          {fmt(catchup.done)} / {fmt(catchup.total)}
        </div>
      </div>
    </div>
  );
}

/**
 * The "while you were away" report (Phase 5A.3). Shown after a reopen whose offline
 * catch-up produced lineage drama. Narrated by GENERATION/TICK — never wall-clock,
 * which is invalid across a catch-up boundary. Grayscale chrome; the report is a
 * modal-ish panel the visitor dismisses to enter the (already-live) world.
 */
function WhileYouWereAwayReport(): React.ReactElement | null {
  const report = useSimStore((s) => s.report);
  const dismiss = useSimStore((s) => s.dismissReport);
  if (report === null) return null;

  // Narrate in the same plain language as the chronicle — bloodlines by colour, never by
  // id — keeping the most recent few.
  const events = report.events.slice().sort((a, b) => a.tick - b.tick);
  const shown = events.slice(-6);
  const extraCount = events.length - shown.length;

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-[var(--bg)]/95 backdrop-blur-sm">
      <div
        className="panel w-80 p-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby="away-report-title"
      >
        <div className="mb-1 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
          while you were away
        </div>
        <div id="away-report-title" className="display mb-1 text-lg text-[var(--fg)]">
          {fmt(report.nowTick - report.sinceTick)} ticks passed
        </div>
        <div className="tabular mb-4 text-[11px] text-[var(--fg-mute)]">
          tick {fmt(report.sinceTick)} → {fmt(report.nowTick)}
        </div>
        <ul className="mb-5 space-y-1.5">
          {shown.map((e) => (
            <li key={e.key} className="flex items-baseline gap-2 text-sm text-[var(--fg-dim)]">
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 translate-y-[-1px] rounded-full"
                style={{ background: `hsl(${e.hue.toFixed(0)} 60% 58%)` }}
              />
              {narrate(e)}
            </li>
          ))}
          {extraCount > 0 && (
            <li className="text-[11px] uppercase tracking-wider text-[var(--fg-mute)]">
              + {fmt(extraCount)} more events
            </li>
          )}
        </ul>
        <button
          type="button"
          onClick={dismiss}
          // biome-ignore lint/a11y/noAutofocus: the report is a modal with one action
          autoFocus
          className="btn-accent w-full px-2 py-2 text-sm"
        >
          enter world
        </button>
      </div>
    </div>
  );
}

/**
 * Onboarding captions (Phase 5B.2) — a COLD OPEN, not a tutorial. On the first visit a
 * few unobtrusive grayscale captions fade in over the already-living pre-evolved world,
 * then fade out and get out of the way (SPEC.md §Player Experience). Shown once, gated
 * by a localStorage flag; never on a returning visit.
 */
const VISITED_KEY = "vivarium:visited";
/** Pure read — is this the first visit? MUST NOT mutate storage (see the effect below):
 * marking the flag is a separate, deferred step so the check stays idempotent. */
function isFirstVisit(): boolean {
  try {
    return localStorage.getItem(VISITED_KEY) !== "1";
  } catch {
    return false;
  }
}
function markVisited(): void {
  try {
    localStorage.setItem(VISITED_KEY, "1");
  } catch {
    // storage-denied — best effort; the caption simply shows again next time.
  }
}

/** Below this age a world is still its founders, not something that has evolved. */
const SETTLED_TICK = 5_000;

function OnboardingCaptions(): React.ReactElement | null {
  // Capture "is this a first visit?" ONCE, synchronously, in the state initializer. React
  // runs the initializer exactly once (it is NOT re-run by StrictMode's double-invoke),
  // and the read is pure. This is the key to StrictMode-safety: the effect below decides
  // whether to run off this captured boolean, NOT off a live storage read that the effect
  // itself mutates — the old bug was exactly that self-mutating read, which stranded the
  // caption on-screen permanently after the double-invoke.
  const [isFirst] = useState(isFirstVisit);
  const [phase, setPhase] = useState<0 | 1 | 2>(0);
  const report = useSimStore((s) => s.report);
  const tick = useSimStore((s) => s.stats?.tick ?? 0);
  // Dismiss the moment the visitor engages (inspects a creature) — the caption's whole job
  // is to prompt that first click, so once it happens the words have done their job and
  // should get out of the way. This also makes the fade robust to background-tab timer
  // throttling: engagement, not just elapsed time, ends the onboarding.
  const inspected = useSimStore((s) => s.inspected);
  const touring = useSimStore((s) => s.touring);
  useEffect(() => {
    if (!isFirst) return;
    // Mark visited now that we've committed to showing the intro. Idempotent, so a
    // StrictMode re-run is harmless; and it never feeds back into the `isFirst` decision
    // (that was captured once above), so the timers always (re)schedule cleanly.
    markVisited();
    setPhase(1);
    const t1 = setTimeout(() => setPhase(2), 5200);
    const t2 = setTimeout(() => setPhase(0), 6600);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [isFirst]);
  useEffect(() => {
    if (inspected !== null || touring) setPhase(0);
  }, [inspected, touring]);
  // The report modal owns the screen; don't overlap captions with it.
  if (phase === 0 || report !== null) return null;
  const young = tick < SETTLED_TICK;
  return (
    // Sit the captions low-center (above the timeline), NOT at top-16 where they
    // collided with the Toolbar + its tool hint. A soft panel plate lifts the words off
    // the busy world so they stay legible over any terrain.
    <div
      className={`pointer-events-none absolute bottom-52 left-1/2 -translate-x-1/2 sm:bottom-28 text-center transition-opacity duration-1000 ${
        phase === 1 ? "opacity-100" : "opacity-0"
      }`}
    >
      <div className="panel px-5 py-3">
        <div className="display text-sm tracking-wide text-[var(--fg)]">
          {young
            ? "A newborn world. Everything it becomes will evolve in front of you."
            : `This world has been evolving on its own for ${fmt(tick)} ticks.`}
        </div>
        <div className="mt-1 text-[11px] uppercase tracking-widest text-[var(--fg-mute)]">
          nobody scripted what these creatures do · click one to read its genome
        </div>
      </div>
    </div>
  );
}

/**
 * A subtle indicator that something failed. An autosave failure is non-fatal and says so;
 * a worker crash is NOT — the worker owns the World and the tick loop, so world time has
 * stopped for good and only a reload recovers. Reporting the second as the first would
 * tell the user their world is merely unsaved when it is actually dead.
 */
const PERSIST_ERROR_LABEL: Record<PersistErrorKind, string> = {
  autosave: "autosave failed",
  import: "couldn't read that save file",
  export: "couldn't save that file",
  boot: "couldn't start the simulation",
  worker: "lost a frame from the simulation",
  storage: "autosave off · saved world unreadable",
  superseded: "autosave off · saving in another tab",
};

const TRANSIENT_ERROR_MS = 8000;

function PersistErrorBadge(): React.ReactElement | null {
  const persistError = useSimStore((s) => s.persistError);
  const persistErrorKind = useSimStore((s) => s.persistErrorKind);
  const persistErrorSeq = useSimStore((s) => s.persistErrorSeq);
  const workerCrashed = useSimStore((s) => s.workerCrashed);
  const dismiss = useSimStore((s) => s.dismissError);
  const transient = !workerCrashed && isTransientError(persistErrorKind);
  // biome-ignore lint/correctness/useExhaustiveDependencies: persistErrorSeq restarts the fade for a repeated identical error
  useEffect(() => {
    if (persistError === null || !transient) return;
    const t = setTimeout(dismiss, TRANSIENT_ERROR_MS);
    return () => clearTimeout(t);
  }, [persistError, persistErrorSeq, transient, dismiss]);
  if (persistError === null) return null;
  // Name the subsystem that actually failed. "autosave failed" is the most alarming
  // thing this badge can say — it tells the user their world is not being kept — so it
  // must not be the fallback for an export, a boot throw, or a dropped frame.
  const label = workerCrashed
    ? "simulation stopped · reload to recover"
    : PERSIST_ERROR_LABEL[persistErrorKind];
  return (
    <div
      role="status"
      title={persistError}
      // Above the timeline on phones; above everything but modals everywhere, because on a
      // crash its button is the only way back.
      className="panel absolute bottom-[9rem] left-4 z-30 flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 px-2 py-1 text-[10px] uppercase tracking-widest text-[var(--warn)] sm:bottom-11"
    >
      <span className="cursor-help">{label}</span>
      {workerCrashed ? (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="text-[var(--fg-dim)] hover:text-[var(--fg)]"
        >
          reload
        </button>
      ) : (
        <button
          type="button"
          onClick={dismiss}
          className="text-[var(--fg-mute)] hover:text-[var(--fg)]"
          aria-label="dismiss"
        >
          ✕
        </button>
      )}
    </div>
  );
}

/** Shown between choosing a world on the landing and the worker reporting it ready, so a
 * slow cold-open download or storage read doesn't look like a frozen screen. Catch-up
 * has its own overlay with progress. */
function EnteringOverlay(): React.ReactElement | null {
  const phase = useSimStore((s) => s.phase);
  const catchup = useSimStore((s) => s.catchup);
  if (phase !== "entering" || catchup !== null) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center">
      <div className="panel px-4 py-2 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
        waking the world…
      </div>
    </div>
  );
}

export function App(): React.ReactElement {
  const phase = useSimStore((s) => s.phase);
  const scienceMode = useSimStore((s) => s.scienceMode);
  // Boot the worker once. What happens next depends on entry policy: a shared-URL link
  // boots straight in; otherwise the Landing shows and the visitor picks a source.
  // Auto-play is driven by the worker's `ready` event (after any offline catch-up).
  useEffect(() => {
    startWorker();
  }, []);

  const live = phase === "live";
  const workerCrashed = useSimStore((s) => s.workerCrashed);
  const [helpOpen, setHelpOpen] = useState(false);
  const labOpen = useLabStore((s) => s.open);
  const panelsOpen = useSimStore((s) => s.panelsOpen);
  const setPanelsOpen = useSimStore((s) => s.setPanelsOpen);
  const inspecting = useSimStore((s) => s.inspected !== null);
  // On phones the toolbar sits under the corner buttons; Terrarium's influence meter adds
  // a row, so the docks start lower to keep their headers (the inspector's close) clear.
  const terrarium = useSimStore((s) => s.terrarium);
  const dockTop = terrarium ? "top-36" : "top-28";
  useShortcuts(live && !workerCrashed, helpOpen, setHelpOpen);

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[var(--bg)] text-[var(--fg)]">
      {/* The world renders in every phase. On the landing it stays mostly visible (it is
          the hero of a game title screen); Landing itself lays a cinematic vignette over
          it for legibility rather than a flat dimming scrim. */}
      <div
        className={`absolute inset-0 transition-opacity duration-700 ${
          phase === "landing" ? "opacity-95" : "opacity-100"
        }`}
      >
        <SimCanvas />
      </div>

      {/* Live-world chrome mounts only once the world is live, so nothing floats over the
          landing or the catch-up overlay. Panels live in scrollable docks so they never
          clip or overlap regardless of viewport height. */}
      {live && (
        <>
          <Toolbar />

          {/* Left dock: world stats + controls. Scrolls if the viewport is short. The
              padding (px/pb) gives the panels' soft shadows and rounded corners room so
              the scroll container doesn't shave them; the negative margin keeps the dock
              flush to the screen edge despite that padding. */}
          {/* Phones have room for one dock: a clicked creature's card takes the screen. */}
          {panelsOpen && (
            <div
              className={`pointer-events-none absolute left-0 ${dockTop} bottom-32 sm:bottom-16 w-64 flex-col gap-3 overflow-y-auto px-4 pb-4 md:top-3 md:flex [&>*]:pointer-events-auto ${inspecting ? "hidden" : "flex"}`}
            >
              <Hud />
              <ControlPanel />
            </div>
          )}

          {/* Right dock: inspector + the chronicle, with the analysis charts appended only
              in science mode. The feed sits above the charts deliberately — it is what a
              newcomer should read first, and in the default view it is the whole dock. With
              the panels hidden, a clicked creature's card still shows. */}
          {(panelsOpen || inspecting) && (
            <div
              className={`pointer-events-none absolute right-0 ${dockTop} bottom-32 sm:bottom-16 flex w-[21rem] max-w-full md:top-14 flex-col items-end gap-3 overflow-y-auto px-4 pb-4 [&>*]:pointer-events-auto`}
            >
              <Inspector />
              {panelsOpen && (
                // Phones show the stats dock instead; the chronicle needs the width.
                <div className="hidden w-full flex-col items-end gap-3 md:flex">
                  <EventFeed />
                  {scienceMode && (
                    <Suspense fallback={null}>
                      <Charts />
                    </Suspense>
                  )}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => setPanelsOpen(!panelsOpen)}
            className="panel btn-ghost absolute right-14 top-4 z-20 flex h-8 items-center px-2.5 text-[10px] uppercase tracking-widest"
            title={
              panelsOpen
                ? "Hide the side panels and watch the world (H)"
                : "Show the side panels (H)"
            }
            aria-pressed={panelsOpen}
          >
            panels
          </button>
          <HelpLegend open={helpOpen} setOpen={setHelpOpen} />

          <Timeline />
          <ExtinctionOverlay />
          <PersistErrorBadge />
          <WorldLabel />
          <OnboardingCaptions />
          <Tour />
          {labOpen && !workerCrashed && (
            <Suspense fallback={null}>
              <Laboratory />
            </Suspense>
          )}
        </>
      )}

      <Landing />
      <EnteringOverlay />
      <CatchupOverlay />
      <WhileYouWereAwayReport />
    </div>
  );
}
