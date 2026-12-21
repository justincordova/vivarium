/**
 * Landing.tsx — the game title screen (SPEC.md §Player Experience).
 *
 * Opens over the LIVE world (App keeps <SimCanvas/> mounted, only lightly dimmed): the
 * world is the hero. This lays a cinematic top/bottom vignette for legibility, then a
 * centered title, one evocative line, and stacked actions — the grammar of a game title,
 * not a product page. Actions are simple: "Enter" opens the pre-evolved, living world.
 * With a save, "Resume" leads and starting over takes a second, explicit click (a new
 * world overwrites the save). A shared link that would replace a save is offered here
 * instead of being opened silently.
 *
 * Chrome only: reads the store and calls `bootWorld(source)`; runs no sim logic.
 */

import { useSimStore } from "@store/useSimStore";
import { useEffect, useState } from "react";
import { describeSavedWorld } from "./narrate";

export function Landing(): React.ReactElement | null {
  const phase = useSimStore((s) => s.phase);
  const hasSave = useSimStore((s) => s.hasSave);
  const saveIsStale = useSimStore((s) => s.saveIsStale);
  const saveProbed = useSimStore((s) => s.saveProbed);
  const savedAt = useSimStore((s) => s.savedAt);
  const sharedLink = useSimStore((s) => s.sharedLink);
  const bootWorld = useSimStore((s) => s.bootWorld);
  const [confirmNew, setConfirmNew] = useState(false);
  // Like the other destructive confirms, the armed state lapses after a few seconds.
  useEffect(() => {
    if (!confirmNew) return;
    const t = setTimeout(() => setConfirmNew(false), 4000);
    return () => clearTimeout(t);
  }, [confirmNew]);
  if (phase !== "landing") return null;
  // Until the storage probe answers, a click could land on top of a save it hasn't seen.
  const mayHaveSave = hasSave || !saveProbed;

  // A stale save is the one measured to stall, so "new world" leads there; otherwise the
  // visitor's own world does.
  const resumeFirst = hasSave && !saveIsStale && sharedLink === null;
  const newWorld = (
    <button
      key="new"
      type="button"
      onClick={() => {
        if (mayHaveSave && !confirmNew) setConfirmNew(true);
        else bootWorld("cold-open");
      }}
      className={`${resumeFirst || sharedLink !== null ? "btn-ghost py-3" : "btn-accent py-3.5"} min-w-[16rem] px-8 text-base tracking-wide`}
    >
      {confirmNew && mayHaveSave ? "Replace your saved world?" : hasSave ? "New world" : "Enter"}
    </button>
  );
  const resume = hasSave && (
    <button
      key="resume"
      type="button"
      onClick={() => bootWorld("continue")}
      className={`${resumeFirst ? "btn-accent py-3.5" : "btn-ghost py-3"} min-w-[16rem] px-8 text-base tracking-wide`}
    >
      <span className="block">Resume your world</span>
      {savedAt !== null && (
        <span
          className={`mt-0.5 block text-[11px] tracking-normal ${resumeFirst ? "text-[var(--accent-ink)] opacity-80" : "text-[var(--fg-mute)]"}`}
        >
          {describeSavedWorld(savedAt, Date.now())}
        </span>
      )}
    </button>
  );

  return (
    <div className="absolute inset-0 z-40 overflow-hidden">
      {/* Living aurora behind everything, so the title screen breathes with the brand's
          bioluminescent glow even before the world boots (no flat black void). */}
      <div className="landing-aurora" aria-hidden="true" />

      {/* Cinematic vignette: darken top & bottom (letterbox feel) and the far edges, so
          the title and buttons stay legible while the world still BREATHES through the
          middle — the living world is the hero of the title screen, so keep the center
          clear and only dim enough for text contrast. */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, rgba(6,10,9,0.7) 0%, rgba(6,10,9,0.08) 30%, rgba(6,10,9,0.08) 60%, rgba(6,10,9,0.82) 100%)",
        }}
      />
      <div
        className="absolute inset-0"
        style={{
          background: "radial-gradient(80% 80% at 50% 45%, transparent 52%, rgba(6,10,9,0.5) 100%)",
        }}
      />

      {/* Centered title stack. */}
      <div className="relative flex h-full w-full flex-col items-center justify-center px-6 text-center">
        <img
          src="/vivarium-mark.svg"
          alt=""
          aria-hidden="true"
          width={72}
          height={72}
          className="landing-float mb-6 h-[4.5rem] w-[4.5rem] drop-shadow-[0_0_30px_rgba(34,211,238,0.5)]"
        />

        <h1 className="display text-[clamp(3rem,11vw,7rem)] font-semibold leading-none tracking-tight text-[var(--fg)] drop-shadow-[0_2px_24px_rgba(0,0,0,0.6)]">
          vivarium
        </h1>
        <div className="landing-rule mx-auto mt-5 h-px w-40" />
        <p className="mt-5 max-w-md text-[15px] leading-relaxed tracking-wide text-[var(--fg-dim)]">
          A living world that evolves itself. Nobody scripts what happens next.
        </p>

        <div className="mt-10 flex flex-col items-center gap-3">
          {sharedLink !== null && (
            <>
              <button
                type="button"
                onClick={() => bootWorld("shared")}
                className="btn-accent min-w-[16rem] px-8 py-3.5 text-base tracking-wide"
              >
                Open the shared world
              </button>
              {hasSave && (
                <p className="max-w-[19rem] text-[12px] leading-relaxed text-[var(--fg-mute)]">
                  Someone sent you world seed {sharedLink.seed}. Opening it replaces your saved
                  world.
                </p>
              )}
            </>
          )}
          {resumeFirst ? [resume, newWorld] : [newWorld, resume]}
          {/* A saved world keeps the size it was created at (resizing a live world would
              teleport every creature), and worlds from before the rebalance are the ones
              measured to stall and collapse. Say so plainly and let them choose — do not
              silently serve a broken world, and do not silently delete their save. */}
          {hasSave && saveIsStale && (
            <p className="mt-1 max-w-[19rem] text-[12px] leading-relaxed text-[var(--fg-mute)]">
              Your saved world is from an older, unbalanced version — life there tends to stall. A
              new world is livelier.
            </p>
          )}
        </div>

        <div className="absolute bottom-7 left-0 right-0 text-[11px] uppercase tracking-[0.25em] text-[var(--fg-mute)]">
          inside: drag to pan · scroll or pinch to zoom · click a creature
        </div>
      </div>
    </div>
  );
}
