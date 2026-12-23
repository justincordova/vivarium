/**
 * Laboratory.tsx — fork the live world, change one setting on one branch, run both from
 * the same moment, and compare (SPEC §Laboratory).
 *
 * Lazy-loaded with the other recharts views. The live world keeps running behind the
 * panel; the experiment runs in its own worker (`useLabStore`).
 */

import { type LabStatus, useLabStore } from "@store/useLabStore";
import { useSimStore } from "@store/useSimStore";
import { LAB_HORIZONS, type LabSample, type LabVerdict } from "@worker/lab";
import { useEffect, useRef, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { suggestedValue, summarize } from "./labSummary";
import { formatParam, PARAMS, type ParamDef } from "./params";

const AXIS = { fontSize: 9, fontFamily: "ui-monospace, Menlo, monospace", fill: "#6f8b80" };
const GRID = "#1a2823";
const CONTROL = "#5eeabe";
const VARIANT = "#f6c65b";

function fmt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function CompareChart({
  label,
  field,
  control,
  variant,
}: {
  label: string;
  field: "population" | "species";
  control: LabSample[];
  variant: LabSample[];
}): React.ReactElement {
  const data = control.map((c, i) => ({
    tick: c.tick,
    control: c[field],
    variant: variant[i]?.[field],
  }));
  return (
    <div>
      <div className="mb-1 text-[10px] uppercase tracking-widest text-[var(--fg-mute)]">
        {label}
      </div>
      <ResponsiveContainer width="100%" height={96}>
        <LineChart data={data} margin={{ top: 2, right: 4, bottom: 0, left: -6 }}>
          <CartesianGrid stroke={GRID} strokeDasharray="2 3" />
          <XAxis dataKey="tick" tick={AXIS} stroke={GRID} minTickGap={40} />
          <YAxis tick={AXIS} stroke={GRID} width={34} allowDecimals={false} />
          <Tooltip
            contentStyle={{
              background: "rgb(22 34 30)",
              border: "1px solid rgb(150 210 185 / 0.15)",
              borderRadius: 8,
              fontSize: 11,
            }}
            labelFormatter={(t) => `+${fmt(Number(t))} ticks`}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="control"
            name="unchanged"
            stroke={CONTROL}
            dot={false}
            strokeWidth={1.5}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="variant"
            name="changed"
            stroke={VARIANT}
            dot={false}
            strokeWidth={1.5}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

interface Row {
  label: string;
  title: string;
  value: (v: LabVerdict) => number;
  show: (n: number) => string;
  /** Which direction counts as better, or null when neither does. */
  better: "higher" | "lower" | null;
}

const ROWS: Row[] = [
  {
    label: "survived",
    title: "ticks the population lasted after the fork",
    value: (v) => v.health.survivalTicks,
    show: (n) => `${fmt(n)} ticks`,
    better: "higher",
  },
  {
    label: "average population",
    title: "mean population over the run",
    value: (v) => v.health.meanPopulation,
    show: fmt,
    better: null,
  },
  {
    label: "population swing",
    title: "standard deviation of the population — the boom-and-bust signal",
    value: (v) => Math.sqrt(v.health.populationVariance),
    show: fmt,
    better: "higher",
  },
  {
    label: "breeding groups at the end",
    title: "genetically distinct clusters alive at the horizon",
    value: (v) => v.health.speciesCount,
    show: fmt,
    better: "higher",
  },
  {
    label: "bloodlines lost",
    title: "founder lineages that died out after the fork — a few is turnover, many is a collapse",
    value: (v) => v.health.extinctionEvents,
    show: fmt,
    better: null,
  },
  {
    label: "trait diversity",
    title: "how varied the survivors' traits are (0 = a monoculture)",
    value: (v) => v.health.traitVariance,
    show: (n) => n.toFixed(3),
    better: "higher",
  },
  {
    label: "interest score",
    title:
      "the terrarium score: rewards oscillation and diversity, punishes stagnation and collapse",
    value: (v) => v.score,
    show: (n) => n.toFixed(1),
    better: "higher",
  },
];

function winner(row: Row, a: number, b: number): "control" | "variant" | null {
  if (row.better === null || a === b) return null;
  const higher = b > a ? "variant" : "control";
  if (row.better === "higher") return higher;
  return higher === "variant" ? "control" : "variant";
}

function Verdicts({
  control,
  variant,
}: {
  control: LabVerdict;
  variant: LabVerdict;
}): React.ReactElement {
  return (
    <table className="tabular w-full text-[11px]">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider text-[var(--fg-mute)]">
          <th className="py-1 text-left font-normal" />
          <th className="py-1 text-right font-normal" style={{ color: CONTROL }}>
            unchanged
          </th>
          <th className="py-1 text-right font-normal" style={{ color: VARIANT }}>
            changed
          </th>
        </tr>
      </thead>
      <tbody>
        {ROWS.map((row) => {
          const a = row.value(control);
          const b = row.value(variant);
          const w = winner(row, a, b);
          return (
            <tr key={row.label} className="border-t border-[rgb(var(--panel-border)/0.08)]">
              <td className="cursor-help py-1 text-[var(--fg-mute)]" title={row.title}>
                {row.label}
              </td>
              <td
                className={`py-1 text-right ${w === "control" ? "text-[var(--fg)]" : "text-[var(--fg-dim)]"}`}
              >
                {row.show(a)}
              </td>
              <td
                className={`py-1 text-right ${w === "variant" ? "text-[var(--fg)]" : "text-[var(--fg-dim)]"}`}
              >
                {row.show(b)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function statusLine(status: LabStatus, elapsed: number, horizon: number): string {
  if (status === "starting") return "copying the world…";
  if (status === "running")
    return `running both branches · ${fmt(elapsed)} / ${fmt(horizon)} ticks`;
  return "";
}

export function Laboratory(): React.ReactElement {
  const lab = useLabStore();
  const params = useSimStore((s) => s.params);
  const terrarium = useSimStore((s) => s.terrarium);
  const tick = useSimStore((s) => s.stats?.tick ?? 0);
  const [key, setKey] = useState<string>(PARAMS[0]?.key ?? "MUT_GLOBAL");
  const def = PARAMS.find((p) => p.key === key) ?? (PARAMS[0] as ParamDef);
  const current = params[def.key] ?? def.def;
  const [value, setValue] = useState(() => suggestedValue(def, current));
  const [horizon, setHorizon] = useState<number>(LAB_HORIZONS[1]);
  const [confirmAdopt, setConfirmAdopt] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  // Move focus into the panel on open and hand it back to whatever opened it on close,
  // so keyboard users land in the experiment and don't lose their place afterwards.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (!confirmAdopt) return;
    const t = setTimeout(() => setConfirmAdopt(false), 3000);
    return () => clearTimeout(t);
  }, [confirmAdopt]);

  const busy = lab.status === "starting" || lab.status === "running";
  const ran = lab.spec !== null && lab.status !== "starting";
  const ranDef = PARAMS.find((p) => p.key === lab.spec?.key) ?? def;
  const progress = lab.spec ? lab.elapsed / lab.spec.horizon : 0;

  const chooseKey = (k: string): void => {
    const next = PARAMS.find((p) => p.key === k);
    if (next === undefined) return;
    setKey(k);
    setValue(suggestedValue(next, params[next.key] ?? next.def));
  };

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      className="panel absolute left-1/2 top-1/2 z-40 outline-none max-h-[calc(100dvh-2rem)] w-[34rem] max-w-[calc(100vw-1rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-4"
      role="dialog"
      aria-labelledby="lab-title"
    >
      <div className="mb-1 flex items-baseline justify-between">
        <h2 id="lab-title" className="display text-lg text-[var(--fg)]">
          laboratory
        </h2>
        <button
          type="button"
          onClick={() => lab.setOpen(false)}
          className="text-[11px] uppercase tracking-wide text-[var(--fg-mute)] hover:text-[var(--fg)]"
          aria-label="close the laboratory"
        >
          close ✕
        </button>
      </div>
      <p className="mb-3 text-[12px] leading-relaxed text-[var(--fg-dim)]">
        Copy this world as it is right now into two identical worlds, change one setting in one of
        them, and run both. They share every creature and every roll of the dice, so whatever ends
        up different, the setting did.
      </p>

      <fieldset disabled={busy} className="mb-3 space-y-2 disabled:opacity-50">
        <div className="flex items-center gap-2">
          <span className="w-16 text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">
            change
          </span>
          <select
            value={key}
            onChange={(e) => chooseKey(e.target.value)}
            className="field flex-1 px-1.5 py-1 text-[12px] text-[var(--fg-dim)]"
            aria-label="setting to change"
          >
            {PARAMS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2">
          <span className="w-16 text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">to</span>
          <input
            type="range"
            min={def.min}
            max={def.max}
            step={def.step}
            value={value}
            onChange={(e) => setValue(Number(e.target.value))}
            className="slider flex-1"
            aria-label={`new ${def.label}`}
          />
          <span className="tabular w-28 text-right text-[11px] text-[var(--fg-dim)]">
            {formatParam(current, def.digits)} →{" "}
            <span style={{ color: VARIANT }}>{formatParam(value, def.digits)}</span>
          </span>
        </label>
        <div className="flex items-center gap-2">
          <span className="w-16 text-[10px] uppercase tracking-wide text-[var(--fg-mute)]">
            for
          </span>
          {LAB_HORIZONS.map((h) => (
            <button
              type="button"
              key={h}
              onClick={() => setHorizon(h)}
              className={`ctl tabular flex-1 px-2 py-1 text-xs ${horizon === h ? "ctl-active" : ""}`}
              aria-pressed={horizon === h}
            >
              {fmt(h)} ticks
            </button>
          ))}
        </div>
      </fieldset>

      <div className="mb-3 flex items-center gap-2">
        {busy ? (
          <button type="button" onClick={lab.cancel} className="btn-ghost px-4 py-1.5 text-sm">
            stop
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void lab.start({ key: def.key, value, horizon })}
            disabled={value === current}
            className="btn-accent px-4 py-1.5 text-sm disabled:opacity-40"
            title={value === current ? "pick a different value to compare against" : undefined}
          >
            {ran ? "run again" : "run the experiment"}
          </button>
        )}
        <span className="tabular text-[11px] text-[var(--fg-mute)]" role="status">
          {busy
            ? statusLine(lab.status, lab.elapsed, lab.spec?.horizon ?? horizon)
            : lab.status === "done" && lab.forkTick !== null
              ? `forked at tick ${fmt(lab.forkTick)}`
              : `forks at tick ${fmt(tick)}`}
        </span>
      </div>

      {busy && (
        <div className="mb-3 h-1 overflow-hidden rounded-full bg-[rgb(var(--panel-border)/0.1)]">
          <div
            className="h-full bg-[var(--accent)]"
            style={{ width: `${(progress * 100).toFixed(1)}%` }}
          />
        </div>
      )}

      {lab.status === "error" && (
        <p className="mb-3 text-[12px] text-[var(--danger)]" role="alert">
          The experiment stopped: {lab.error}
        </p>
      )}

      {lab.control.length > 0 && lab.spec !== null && (
        <div className="space-y-3">
          <div className="flex gap-4 text-[10px] uppercase tracking-wider">
            <span style={{ color: CONTROL }}>— unchanged</span>
            <span style={{ color: VARIANT }}>
              — {ranDef.label} {formatParam(lab.spec.value, ranDef.digits)}
            </span>
          </div>
          <CompareChart
            label="population"
            field="population"
            control={lab.control}
            variant={lab.variant}
          />
          <CompareChart
            label="breeding groups"
            field="species"
            control={lab.control}
            variant={lab.variant}
          />
        </div>
      )}

      {lab.status === "done" && lab.verdicts !== null && lab.spec !== null && (
        <div className="mt-3 border-t border-[rgb(var(--panel-border)/0.1)] pt-3">
          <p className="mb-2 text-[12px] leading-relaxed text-[var(--fg)]">
            {summarize(ranDef.label, lab.verdicts.control, lab.verdicts.variant)}
          </p>
          <Verdicts control={lab.verdicts.control} variant={lab.verdicts.variant} />
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (confirmAdopt) {
                  setConfirmAdopt(false);
                  lab.adoptVariant();
                } else {
                  setConfirmAdopt(true);
                }
              }}
              disabled={terrarium}
              className={`ctl px-3 py-1 text-[11px] disabled:opacity-40 ${confirmAdopt ? "ctl-active" : ""}`}
              title={
                terrarium
                  ? "world settings are locked in terrarium mode"
                  : "replace the live world with the changed branch as it is now"
              }
            >
              {confirmAdopt ? "replace your world?" : "keep the changed world"}
            </button>
            <span className="text-[10px] text-[var(--fg-mute)]">
              replaces the live world with the changed branch
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
