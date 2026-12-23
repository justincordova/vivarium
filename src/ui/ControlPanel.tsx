/**
 * ControlPanel.tsx — pause/step/speed/seed + the live parameter sliders (Task 3.3).
 *
 * The mutation-rate slider is the headline (DoD: "adjusts the mutation rate"): it
 * scales the single global multiplier `MUT_GLOBAL` across every per-locus rate
 * (SPEC.md §Mutation — one knob, uniform pressure). Additional sliders expose other
 * *(tunable)* constants live. Every slider dispatches `setParam`, which writes
 * `world.config.tunables` (the sim reads tunables there, never from constants.ts).
 *
 * Soft-organic chrome (docs/designs/soft-organic-ui.md): rounded tactile `.ctl` buttons,
 * `.field` inputs, `.slider` ranges. Changing a slider detaches the world from its
 * shareable URL — surfaced by the "hand-edited" marker on the world label in App.
 */

import { useLabStore } from "@store/useLabStore";
import { useSimStore } from "@store/useSimStore";
import { useEffect, useRef, useState } from "react";
import { formatParam, PARAMS, type ParamDef } from "./params";
import { shareParamsFor, shareUrl } from "./share";

function ParamSlider({ def, locked }: { def: ParamDef; locked: boolean }): React.ReactElement {
  const value = useSimStore((s) => s.params[def.key] ?? def.def);
  const setParam = useSimStore((s) => s.setParam);
  return (
    <label className="block py-1" title={locked ? "locked in terrarium mode" : undefined}>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">
          {def.label}
        </span>
        <span className="tabular text-[11px] text-[var(--fg-dim)]">
          {formatParam(value, def.digits)}
        </span>
      </div>
      <input
        type="range"
        min={def.min}
        max={def.max}
        step={def.step}
        value={value}
        onChange={(e) => setParam(def.key, Number(e.target.value))}
        disabled={locked}
        className="slider w-full disabled:opacity-40"
        aria-label={def.label}
      />
    </label>
  );
}

export function ControlPanel(): React.ReactElement {
  const running = useSimStore((s) => s.running);
  const speed = useSimStore((s) => s.speed);
  const seed = useSimStore((s) => s.seed);
  const toggle = useSimStore((s) => s.toggle);
  const setSpeed = useSimStore((s) => s.setSpeed);
  const stepN = useSimStore((s) => s.step);
  const pause = useSimStore((s) => s.pause);
  const setSeed = useSimStore((s) => s.setSeed);
  const reinit = useSimStore((s) => s.reinit);
  const catchupEnabled = useSimStore((s) => s.catchupEnabled);
  const setCatchupEnabled = useSimStore((s) => s.setCatchupEnabled);
  const scienceMode = useSimStore((s) => s.scienceMode);
  const setScienceMode = useSimStore((s) => s.setScienceMode);
  const terrarium = useSimStore((s) => s.terrarium);
  const setTerrarium = useSimStore((s) => s.setTerrarium);
  // The link recreates the world's starting point — see `copyShare`.
  const origin = useSimStore((s) => s.origin);
  // The worker owns world time; once it is dead the transport cannot do anything.
  const workerCrashed = useSimStore((s) => s.workerCrashed);
  const exportWorld = useSimStore((s) => s.exportWorld);
  const importWorld = useSimStore((s) => s.importWorld);
  const labOpen = useLabStore((s) => s.open);
  const setLabOpen = useLabStore((s) => s.setOpen);
  const touring = useSimStore((s) => s.touring);
  const setTouring = useSimStore((s) => s.setTouring);
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  // Re-init throws the live world away (and autosave then overwrites it), so it takes a
  // second click within a few seconds.
  const [confirmReinit, setConfirmReinit] = useState(false);
  useEffect(() => {
    if (!confirmReinit) return;
    const t = setTimeout(() => setConfirmReinit(false), 3000);
    return () => clearTimeout(t);
  }, [confirmReinit]);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  // The seed box edits text freely (clearing it, typing a minus sign) and only commits a
  // whole number on blur or Enter; anything else snaps back to the current seed.
  const [seedText, setSeedText] = useState(String(seed));
  useEffect(() => setSeedText(String(seed)), [seed]);
  const commitSeed = (): void => {
    const n = Number(seedText.trim());
    if (seedText.trim() !== "" && Number.isFinite(n)) setSeed(n);
    setSeedText(String(Number.isFinite(n) && seedText.trim() !== "" ? Math.trunc(n) : seed));
  };
  const share = shareParamsFor(origin);
  const fileRef = useRef<HTMLInputElement>(null);

  const copyShare = (): void => {
    // The URL encodes the world's ORIGIN — its creation seed + config, a fresh
    // reproducible world — not the current evolved snapshot (that travels by export) and
    // not the mid-run slider edits (the "hand-edited" marker says the link only
    // reproduces the original starting point).
    if (share === null) return;
    const url = shareUrl(share);
    const flash = (): void => setCopied(true);
    // `navigator.clipboard` is undefined on non-secure origins (and can reject on
    // permission denial) — fall back to a prompt so the URL is always obtainable.
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(flash, () => window.prompt("Copy this link:", url));
    } else {
      window.prompt("Copy this link:", url);
    }
  };

  const onImportFile = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (file) void importWorld(file);
    e.target.value = ""; // allow re-importing the same file
  };

  const doStep = (n: number): void => {
    if (running) pause();
    stepN(n);
  };

  return (
    <div className="panel w-52 shrink-0 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[10px] font-medium uppercase tracking-widest text-[var(--fg-dim)]">
          controls
        </span>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)] hover:text-[var(--fg)]"
        >
          {open ? "hide" : "show"}
        </button>
      </div>

      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={toggle}
          disabled={workerCrashed}
          className="ctl tabular flex-1 px-2 py-1.5 text-sm disabled:opacity-40"
          title={workerCrashed ? "the simulation stopped — reload to recover" : undefined}
        >
          {running ? "pause" : "play"}
        </button>
        <button
          type="button"
          onClick={() => doStep(1)}
          disabled={workerCrashed}
          className="ctl tabular px-2 py-1.5 text-sm disabled:opacity-40"
          title="step 1 tick"
        >
          +1
        </button>
        <button
          type="button"
          onClick={() => doStep(100)}
          disabled={workerCrashed}
          className="ctl tabular px-2 py-1.5 text-sm disabled:opacity-40"
          title="step 100 ticks"
        >
          +100
        </button>
      </div>

      <div className="mt-1.5 flex gap-1.5">
        {([1, 2, 4, 8] as const).map((s) => (
          <button
            type="button"
            key={s}
            onClick={() => setSpeed(s)}
            aria-pressed={speed === s}
            className={`ctl tabular flex-1 px-2 py-1 text-xs ${speed === s ? "ctl-active" : ""}`}
          >
            {s}×
          </button>
        ))}
      </div>

      <div className="mt-2.5 flex items-center gap-1.5 border-t border-[rgb(var(--panel-border)/0.1)] pt-2.5">
        <span className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">seed</span>
        <input
          type="text"
          inputMode="numeric"
          value={seedText}
          onChange={(e) => setSeedText(e.target.value)}
          onBlur={commitSeed}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitSeed();
            if (e.key === "Escape" && seedText !== String(seed)) {
              // Undoing the typing is this Esc's whole job; a second one closes a layer.
              e.stopPropagation();
              setSeedText(String(seed));
            }
          }}
          className="field tabular w-14 px-1.5 py-0.5 text-xs"
          aria-label="seed for the next new world"
        />
        <button
          type="button"
          onClick={() => {
            if (confirmReinit) {
              setConfirmReinit(false);
              reinit();
            } else {
              setConfirmReinit(true);
            }
          }}
          disabled={workerCrashed}
          className={`ctl flex-1 px-2 py-1 text-[11px] disabled:opacity-40 ${confirmReinit ? "ctl-active" : ""}`}
          title="start a new world from this seed (replaces the current one)"
        >
          {confirmReinit ? "replace world?" : "new world"}
        </button>
      </div>

      {/* Offline catch-up preference: when on, reopening replays the ticks owed while
          away; when off, the world resumes at its saved tick (time "paused"). */}
      <label className="mt-2.5 flex items-center justify-between border-t border-[rgb(var(--panel-border)/0.1)] pt-2.5">
        <span className="text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">
          catch up offline
        </span>
        <input
          type="checkbox"
          checked={catchupEnabled}
          onChange={(e) => setCatchupEnabled(e.target.checked)}
          className="h-4 w-4 cursor-pointer accent-[var(--accent)]"
          aria-label="catch up offline"
        />
      </label>

      {/* Science mode: reveals the research instrument (distribution + lineage charts,
          trait-variance/novelty readouts, raw lineage ids, per-allele genome editing).
          Off by default so a newcomer meets the world before the measurements; nothing
          is removed by leaving it off. */}
      <label className="mt-2 flex items-center justify-between">
        <span
          className="cursor-help text-[10px] uppercase tracking-wide text-[var(--fg-mute)]"
          title="Show the research instrument: distribution and lineage charts, diversity and novelty readouts, lineage ids, and per-allele genome editing."
        >
          science mode
        </span>
        <input
          type="checkbox"
          checked={scienceMode}
          onChange={(e) => setScienceMode(e.target.checked)}
          className="h-4 w-4 cursor-pointer accent-[var(--accent)]"
          aria-label="science mode"
        />
      </label>

      {/* Terrarium mode: the god-powers stop being free and start costing a refilling
          influence budget, and the world gets scored on how interesting it is. Off by
          default — the unlimited sandbox is an existing feature this must not remove. */}
      <label className="mt-2 flex items-center justify-between">
        <span
          className="cursor-help text-[10px] uppercase tracking-wide text-[var(--fg-mute)]"
          title="Stewardship: god-powers cost a refilling influence budget, and your world is scored on how interesting it is (oscillation and diversity good, stagnation bad)."
        >
          terrarium mode
        </span>
        <input
          type="checkbox"
          checked={terrarium}
          onChange={(e) => setTerrarium(e.target.checked)}
          className="h-4 w-4 cursor-pointer accent-[var(--accent)]"
          aria-label="terrarium mode"
        />
      </label>

      {/* Share (URL) + export/import (file) — Phase 5A.4. */}
      <div className="mt-2.5 grid grid-cols-2 gap-1.5 border-t border-[rgb(var(--panel-border)/0.1)] pt-2.5">
        <button
          type="button"
          onClick={copyShare}
          disabled={share === null}
          className="ctl px-2 py-1 text-[11px] disabled:opacity-40"
          title={
            share === null
              ? "this world has no share link (it predates them or was made with other settings) — use export"
              : `copy a link that starts this world over from seed ${share.seed}`
          }
        >
          {copied ? "copied" : "share"}
        </button>
        <button
          type="button"
          onClick={exportWorld}
          disabled={workerCrashed}
          className="ctl px-2 py-1 text-[11px] disabled:opacity-40"
          title="download this evolved world as a .viv.gz file"
        >
          export
        </button>
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={workerCrashed}
          className="ctl px-2 py-1 text-[11px] disabled:opacity-40"
          title="load a .viv.gz world file"
        >
          import
        </button>
        <button
          type="button"
          onClick={() => useSimStore.getState().takePhoto()}
          disabled={workerCrashed}
          className="ctl px-2 py-1 text-[11px] disabled:opacity-40"
          title="save what the world looks like right now as a PNG (P)"
        >
          photo
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".gz,.viv,application/gzip"
          onChange={onImportFile}
          className="hidden"
          aria-label="import world file"
        />
      </div>

      <button
        type="button"
        onClick={() => setLabOpen(!labOpen)}
        disabled={workerCrashed}
        className={`ctl mt-1.5 w-full px-2 py-1 text-[11px] disabled:opacity-40 ${labOpen ? "ctl-active" : ""}`}
        title="fork this world, change one setting on one copy, and compare (L)"
        aria-pressed={labOpen}
      >
        laboratory
      </button>
      <button
        type="button"
        onClick={() => setTouring(!touring)}
        disabled={workerCrashed}
        className={`ctl mt-1.5 w-full px-2 py-1 text-[11px] disabled:opacity-40 ${touring ? "ctl-active" : ""}`}
        title="sit back while the camera visits one notable creature after another (T)"
        aria-pressed={touring}
      >
        tour
      </button>

      {open && (
        <div className="mt-2.5 border-t border-[rgb(var(--panel-border)/0.1)] pt-1.5">
          {terrarium && (
            <p className="py-1 text-[10px] text-[var(--fg-mute)]">
              World settings are locked in terrarium mode.
            </p>
          )}
          {PARAMS.map((d) => (
            <ParamSlider key={d.key} def={d} locked={terrarium} />
          ))}
        </div>
      )}
    </div>
  );
}
