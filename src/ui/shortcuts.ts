/**
 * shortcuts.ts — keyboard shortcuts for the live world.
 *
 * `resolveShortcut` is a pure key → action map (unit-tested in Node); `useShortcuts`
 * binds it to `window` and dispatches into the store. Keys are ignored while the user is
 * typing in a field or holding a browser/OS modifier, so the seed input and Cmd-R keep
 * working.
 */

import { useLabStore } from "@store/useLabStore";
import { type Speed, type Tool, useSimStore } from "@store/useSimStore";
import { useEffect } from "react";
import { fitView, ZOOM_STEP, zoomView } from "./view";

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
  | { kind: "photo" }
  | { kind: "tour" }
  | { kind: "zoom"; factor: number }
  | { kind: "fit" };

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
  {
    keys: "esc",
    does: "close the top layer: laboratory, this legend, a tool, then the selection",
  },
  { keys: "g", does: "toggle science mode" },
  { keys: "l", does: "open / close the laboratory" },
  { keys: "h", does: "hide / show the side panels" },
  { keys: "+ − 0", does: "zoom in · zoom out · fit the world" },
  { keys: "t", does: "start / stop the hands-free tour" },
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
    case "t":
    case "T":
      return { kind: "tour" };
    case "+":
    case "=":
      return { kind: "zoom", factor: ZOOM_STEP };
    case "-":
    case "_":
      return { kind: "zoom", factor: 1 / ZOOM_STEP };
    case "0":
      return { kind: "fit" };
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

/** Keys that act again while held: stepping and zooming. */
const REPEATABLE = new Set(["ArrowRight", "+", "=", "-", "_"]);

function isRange(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.type === "range";
}

/**
 * Whether focus last arrived by pointer rather than Tab. `:focus-visible` can't answer
 * this at keydown time: Chromium marks the element keyboard-focused just before it
 * delivers the very key press we are judging.
 */
let focusFromPointer = false;

/**
 * Space presses a control the user reached by keyboard; the play/pause shortcut must not
 * steal it. A control merely left focused by a mouse click does not count — there Space
 * still means play/pause, and the shortcut swallows the click.
 */
function isKeyboardFocusedControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const control =
    target.tagName === "BUTTON" ||
    target.tagName === "A" ||
    target.tagName === "INPUT" ||
    target.getAttribute("role") === "button";
  return control && !focusFromPointer;
}

/** A dialog's own controls (the Laboratory's) take keys for themselves, not the world. */
function inDialog(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest("[role=dialog]") !== null;
}

/** Where a key press landed, as far as deciding who owns it goes. */
export interface KeyTarget {
  /** A text field, select or contenteditable: it is typing. */
  editable: boolean;
  /** A slider, which moves itself with arrows/Home/End/PageUp/PageDown. */
  range: boolean;
  /** Inside a dialog (the Laboratory), whose controls take keys for themselves. */
  inDialog: boolean;
  /** A button/link/input the user reached by keyboard, which Space should press. */
  keyboardControl: boolean;
}

/**
 * Whether a resolved shortcut is the app's to act on, or belongs to the focused element.
 * Esc always means "close", even from inside a field or a dialog; `l` also closes the
 * Laboratory from inside its own panel. Everything else yields to the focused control.
 */
export function appOwnsKey(key: string, action: ShortcutAction, target: KeyTarget): boolean {
  if (target.range && RANGE_KEYS.has(key)) return false;
  const closes = action.kind === "escape" || (action.kind === "lab" && target.inDialog);
  if (target.editable ? action.kind !== "escape" : !closes && target.inDialog) return false;
  if (action.kind === "toggle" && target.keyboardControl) return false;
  return true;
}

/** What one Esc press closes: only the topmost layer, so closing the legend doesn't also
 * throw away the creature you were reading. */
export type EscapeLayer = "lab" | "help" | "tool" | "selection" | null;

export function escapeLayer(ui: {
  labOpen: boolean;
  helpOpen: boolean;
  tool: Tool;
  hasSelection: boolean;
}): EscapeLayer {
  if (ui.labOpen) return "lab";
  if (ui.helpOpen) return "help";
  if (ui.tool !== "inspect") return "tool";
  if (ui.hasSelection) return "selection";
  return null;
}

/**
 * Bind the shortcuts while `enabled` (the world is live). The legend's open state lives
 * in React, not the store, so `helpOpen`/`setHelp` are how `?` toggles it and Esc closes it.
 * While the "while you were away" report is up, the only key is Esc (enter the world).
 */
export function useShortcuts(
  enabled: boolean,
  helpOpen: boolean,
  setHelp: (update: (open: boolean) => boolean) => void,
): void {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat && !REPEATABLE.has(e.key)) return;
      const s = useSimStore.getState();
      if (s.report !== null) {
        if (e.key === "Escape") {
          e.preventDefault();
          s.dismissReport();
        }
        return;
      }
      const action = resolveShortcut(e);
      if (action === null) return;
      const owned = appOwnsKey(e.key, action, {
        editable: isEditable(e.target),
        range: isRange(e.target),
        inDialog: inDialog(e.target),
        keyboardControl: isKeyboardFocusedControl(e.target),
      });
      if (!owned) return;
      e.preventDefault();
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
        case "escape": {
          const lab = useLabStore.getState();
          const layer = escapeLayer({
            labOpen: lab.open,
            helpOpen,
            tool: s.tool,
            hasSelection:
              s.touring || s.inspected !== null || s.followId !== null || s.spotlight !== null,
          });
          if (layer === "lab") lab.setOpen(false);
          else if (layer === "help") setHelp(() => false);
          else if (layer === "tool") s.setTool("inspect");
          else if (layer === "selection") {
            s.clearInspected();
            s.setTouring(false); // also releases the camera
            s.clearSpotlight();
          }
          // Leave a text field focused: blurring commits what was typed, which is the
          // opposite of what Esc means there.
          if (e.target instanceof HTMLElement && layer !== null && !isEditable(e.target)) {
            e.target.blur();
          }
          break;
        }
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
          s.takePhoto();
          break;
        case "tour":
          s.setTouring(!s.touring);
          break;
        case "zoom":
          zoomView(action.factor);
          break;
        case "fit":
          fitView();
          break;
      }
    };
    const onPointer = (): void => {
      focusFromPointer = true;
    };
    const onTab = (e: KeyboardEvent): void => {
      if (e.key === "Tab") focusFromPointer = false;
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onTab, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onTab, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [enabled, helpOpen, setHelp]);
}
