/**
 * shortcuts.test.ts — the keyboard map (src/ui/shortcuts.ts). Pure resolver, Node env.
 */

import {
  appOwnsKey,
  escapeLayer,
  type KeyTarget,
  resolveShortcut,
  SHORTCUT_HELP,
} from "@ui/shortcuts";
import { ZOOM_STEP } from "@ui/view";
import { describe, expect, it } from "vitest";

describe("resolveShortcut", () => {
  it("maps the transport keys", () => {
    expect(resolveShortcut({ key: " " })).toEqual({ kind: "toggle" });
    expect(resolveShortcut({ key: "ArrowRight" })).toEqual({ kind: "step", ticks: 1 });
    expect(resolveShortcut({ key: "ArrowRight", shiftKey: true })).toEqual({
      kind: "step",
      ticks: 100,
    });
  });

  it("maps 1-4 onto the four speeds", () => {
    expect(["1", "2", "3", "4"].map((key) => resolveShortcut({ key }))).toEqual([
      { kind: "speed", speed: 1 },
      { kind: "speed", speed: 2 },
      { kind: "speed", speed: 4 },
      { kind: "speed", speed: 8 },
    ]);
  });

  it("maps tool keys case-insensitively", () => {
    expect(resolveShortcut({ key: "s" })).toEqual({ kind: "tool", tool: "spawn" });
    expect(resolveShortcut({ key: "X" })).toEqual({ kind: "tool", tool: "delete" });
    expect(resolveShortcut({ key: "[" })).toEqual({ kind: "tool", tool: "paintWaterDown" });
    expect(resolveShortcut({ key: "]" })).toEqual({ kind: "tool", tool: "paintWaterUp" });
  });

  it("leaves browser and OS chords alone", () => {
    expect(resolveShortcut({ key: "r", metaKey: true })).toBeNull();
    expect(resolveShortcut({ key: "s", ctrlKey: true })).toBeNull();
    expect(resolveShortcut({ key: " ", altKey: true })).toBeNull();
  });

  it("maps l onto the laboratory", () => {
    expect(resolveShortcut({ key: "l" })).toEqual({ kind: "lab" });
    expect(resolveShortcut({ key: "L" })).toEqual({ kind: "lab" });
  });

  it("maps h onto hiding the side panels", () => {
    expect(resolveShortcut({ key: "h" })).toEqual({ kind: "panels" });
    expect(resolveShortcut({ key: "H" })).toEqual({ kind: "panels" });
  });

  it("maps t onto the tour", () => {
    expect(resolveShortcut({ key: "t" })).toEqual({ kind: "tour" });
    expect(resolveShortcut({ key: "T" })).toEqual({ kind: "tour" });
  });

  it("maps p onto saving a photo", () => {
    expect(resolveShortcut({ key: "p" })).toEqual({ kind: "photo" });
    expect(resolveShortcut({ key: "P" })).toEqual({ kind: "photo" });
    expect(resolveShortcut({ key: "p", metaKey: true })).toBeNull();
  });

  it("maps + - 0 onto camera zoom and fit, leaving the browser's own zoom chords", () => {
    expect(resolveShortcut({ key: "+" })).toEqual({ kind: "zoom", factor: ZOOM_STEP });
    expect(resolveShortcut({ key: "=" })).toEqual({ kind: "zoom", factor: ZOOM_STEP });
    expect(resolveShortcut({ key: "-" })).toEqual({ kind: "zoom", factor: 1 / ZOOM_STEP });
    expect(resolveShortcut({ key: "0" })).toEqual({ kind: "fit" });
    expect(resolveShortcut({ key: "=", metaKey: true })).toBeNull();
    expect(resolveShortcut({ key: "-", ctrlKey: true })).toBeNull();
  });

  it("ignores unbound keys", () => {
    expect(resolveShortcut({ key: "q" })).toBeNull();
    expect(resolveShortcut({ key: "Enter" })).toBeNull();
  });

  it("documents every binding it resolves", () => {
    const text = SHORTCUT_HELP.map((r) => r.keys).join(" ");
    for (const k of [
      "space",
      "→",
      "1",
      "4",
      "i",
      "s",
      "x",
      "[",
      "]",
      "esc",
      "g",
      "l",
      "h",
      "p",
      "?",
    ]) {
      expect(text).toContain(k);
    }
  });
});

describe("escapeLayer", () => {
  const base = { labOpen: false, helpOpen: false, tool: "inspect" as const, hasSelection: false };

  it("closes only the topmost layer", () => {
    const all = { labOpen: true, helpOpen: true, tool: "spawn" as const, hasSelection: true };
    expect(escapeLayer(all)).toBe("lab");
    expect(escapeLayer({ ...all, labOpen: false })).toBe("help");
    expect(escapeLayer({ ...all, labOpen: false, helpOpen: false })).toBe("tool");
    expect(escapeLayer({ ...base, hasSelection: true })).toBe("selection");
  });

  it("does nothing when nothing is open", () => {
    expect(escapeLayer(base)).toBeNull();
  });
});

describe("appOwnsKey", () => {
  const plain: KeyTarget = {
    editable: false,
    range: false,
    inDialog: false,
    keyboardControl: false,
  };
  const own = (key: string, target: Partial<KeyTarget> = {}): boolean => {
    const action = resolveShortcut({ key });
    if (action === null) throw new Error(`unbound key ${key}`);
    return appOwnsKey(key, action, { ...plain, ...target });
  };

  it("takes every shortcut over the bare world", () => {
    for (const key of [" ", "ArrowRight", "1", "s", "Escape", "?", "l", "+"]) {
      expect(own(key)).toBe(true);
    }
  });

  it("lets a text field keep everything but Esc", () => {
    expect(own("s", { editable: true })).toBe(false);
    expect(own(" ", { editable: true })).toBe(false);
    expect(own("Escape", { editable: true })).toBe(true);
  });

  it("lets a focused slider keep its arrows but not the other shortcuts", () => {
    expect(own("ArrowRight", { range: true })).toBe(false);
    expect(own("2", { range: true })).toBe(true);
  });

  it("lets a dialog keep its keys except the ones that close it", () => {
    expect(own(" ", { inDialog: true })).toBe(false);
    expect(own("Escape", { inDialog: true })).toBe(true);
    expect(own("l", { inDialog: true })).toBe(true);
  });

  it("lets Space press a keyboard-focused control, but not one left focused by a click", () => {
    expect(own(" ", { keyboardControl: true })).toBe(false);
    expect(own("1", { keyboardControl: true })).toBe(true);
    expect(own(" ", { keyboardControl: false })).toBe(true);
  });
});
