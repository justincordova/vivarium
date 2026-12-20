/**
 * shortcuts.ts — keyboard shortcuts for the live world.
 *
 * `resolveShortcut` is a pure key → action map (unit-tested in Node); `useShortcuts`
 * binds it to `window` and dispatches into the store. Keys are ignored while the user is
 * typing in a field or holding a browser/OS modifier, so the seed input and Cmd-R keep
 * working.
 */

import { useLabStore } from "@store/useLabStore";
import { latestFrame, type Speed, type Tool, useSimStore } from "@store/useSimStore";
import { useEffect } from "react";
import { savePhoto } from "./photo";

export type ShortcutAction =
  | { kind: "toggle" }
  | { kind: "step"; ticks: number }
  | { kind: "speed"; speed: Speed }
  | { kind: "tool"; tool: Tool }
  | { kind: "escape" }
  | { kind: "help" }
  | { kind: "science" }
  | { kind: "lab" }
  | { kind: "panels" }
  | { kind: "photo" };

/** The subset of a KeyboardEvent the resolver reads — lets tests pass plain objects. */
export interface KeyLike {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

const SPEED_KEYS: Record<string, Speed> = { "1": 1, "2": 2, "3": 4, "4": 8 };

const TOOL_KEYS: Record<string, Tool> = {
  i: "inspect",
  s: "spawn",
  x: "delete",
  "[": "paintWaterDown",
  "]": "paintWaterUp",
};

/** One row of the help panel's shortcut list. Kept beside the map so they cannot drift. */
export const SHORTCUT_HELP: ReadonlyArray<{ keys: string; does: string }> = [
  { keys: "space", does: "play / pause" },
  { keys: "→ / shift →", does: "step 1 / 100 ticks (pauses)" },
  { keys: "1 2 3 4", does: "speed 1× 2× 4× 8×" },
  { keys: "i s x [ ]", does: "inspect · spawn · delete · drought · flood" },
  { keys: "esc", does: "deselect, stop following, clear highlight, back to inspect, close panels" },
  { keys: "g", does: "toggle science mode" },
  { keys: "l", does: "open / close the laboratory" },
  { keys: "h", does: "hide / show the side panels" },
  { keys: "p", does: "save a photo of the world (PNG)" },
  { keys: "?", does: "this legend" },
];

export function resolveShortcut(e: KeyLike): ShortcutAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case " ":
      return { kind: "toggle" };
    case "ArrowRight":
      return { kind: "step", ticks: e.shiftKey ? 100 : 1 };
    case "Escape":
      return { kind: "escape" };
    case "?":
      return { kind: "help" };
    case "g":
    case "G":
      return { kind: "science" };
    case "l":
    case "L":
      return { kind: "lab" };
    case "h":
    case "H":
      return { kind: "panels" };
    case "p":
    case "P":
      return { kind: "photo" };
  }
  const speed = SPEED_KEYS[e.key];
  if (speed !== undefined) return { kind: "speed", speed };
  const tool = TOOL_KEYS[e.key.toLowerCase()];
  if (tool !== undefined) return { kind: "tool", tool };
  return null;
}

/** True when the key belongs to whatever the user is typing into, not to the app. */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  // Checkboxes/ranges hold focus after a click; Space would re-toggle them instead of the
  // world, so let the control keep Space but still honour the other shortcuts.
  const type = (target as HTMLInputElement).type;
  return type !== "checkbox" && type !== "range" && type !== "button";
}

const RANGE_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function isRange(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.type === "range";
}

/**
 * Bind the shortcuts while `enabled` (the world is live). The legend's open state lives
 * in React, not the store, so `setHelp` is how `?` toggles it and Esc closes it.
 */
export function useShortcuts(
  enabled: boolean,
  setHelp: (update: (open: boolean) => boolean) => void,
): void {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat && e.key !== "ArrowRight") return;
      if (isEditable(e.target)) return;
      // A focused slider owns its own keyboard: arrows and Home/End move it.
      if (isRange(e.target) && RANGE_KEYS.has(e.key)) return;
      const action = resolveShortcut(e);
      if (action === null) return;
      // A focused button would also "click" on Space; the shortcut wins.
      if (action.kind === "toggle" && e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      const s = useSimStore.getState();
      switch (action.kind) {
        case "toggle":
          s.toggle();
          break;
        case "step":
          if (s.running) s.pause();
          s.step(action.ticks);
          break;
        case "speed":
          s.setSpeed(action.speed);
          break;
        case "tool":
          s.setTool(action.tool);
          break;
        case "escape":
          s.clearInspected();
          s.setFollow(null);
          s.clearSpotlight();
          s.setTool("inspect");
          setHelp(() => false);
          useLabStore.getState().setOpen(false);
          break;
        case "help":
          setHelp((open) => !open);
          break;
        case "science":
          s.setScienceMode(!s.scienceMode);
          break;
        case "lab": {
          const lab = useLabStore.getState();
          lab.setOpen(!lab.open);
          break;
        }
        case "panels":
          s.setPanelsOpen(!s.panelsOpen);
          break;
        case "photo":
          void savePhoto(latestFrame.current?.tick ?? 0);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, setHelp]);
}
