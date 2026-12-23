/**
 * view.ts — lets code outside the canvas (keyboard shortcuts) move the camera.
 *
 * The camera lives in a ref inside `SimCanvas` so pan/zoom never re-render React.
 * `SimCanvas` registers its zoom/fit handlers here on mount; until then these are no-ops.
 */

export interface ViewControls {
  /** Zoom about the canvas center; >1 zooms in. */
  zoom: (factor: number) => void;
  /** Fit the whole world in view. */
  fit: () => void;
  /** Zoom in far enough to watch one creature; never zooms out. */
  closeUp: () => void;
}

/** One zoom step: the on-screen −/+ buttons and the `-`/`+` keys. */
export const ZOOM_STEP = 1.25;

let view: ViewControls | null = null;

/** Called by `SimCanvas` with its handlers on mount, and with null on unmount. */
export function registerView(controls: ViewControls | null): void {
  view = controls;
}

export function zoomView(factor: number): void {
  view?.zoom(factor);
}

export function fitView(): void {
  view?.fit();
}

export function closeUpView(): void {
  view?.closeUp();
}
