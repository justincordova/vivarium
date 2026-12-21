/**
 * photo.ts — save what the world canvas shows right now as a PNG.
 *
 * The canvas is the whole picture (terrain, life, day/night tint) without the chrome, so
 * a photo is just its pixels. `SimCanvas` registers its element here on mount; the
 * store's `takePhoto` (control panel button, `p` shortcut) calls `savePhoto`.
 */

import { downloadFile } from "./share";

let worldCanvas: HTMLCanvasElement | null = null;

/** Called by `SimCanvas` with its element on mount, and with null on unmount. */
export function registerWorldCanvas(canvas: HTMLCanvasElement | null): void {
  worldCanvas = canvas;
}

/** File name for a photo taken at `tick`. */
export function photoName(tick: number): string {
  return `vivarium-tick-${Math.max(0, Math.trunc(tick))}.png`;
}

/**
 * Download the current canvas as `vivarium-tick-<tick>.png`. Resolves false when there
 * is nothing to photograph (no canvas yet) or the browser could not encode it.
 */
export function savePhoto(tick: number): Promise<boolean> {
  const canvas = worldCanvas;
  if (canvas === null) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      canvas.toBlob((png) => {
        if (png === null) {
          resolve(false);
          return;
        }
        try {
          downloadFile(png, photoName(tick));
          resolve(true);
        } catch {
          resolve(false);
        }
      }, "image/png");
    } catch {
      // A tainted or zero-sized canvas makes toBlob throw instead of passing null.
      resolve(false);
    }
  });
}
