/**
 * SimCanvas.tsx — the canvas element + the requestAnimationFrame render loop.
 *
 * This component runs NO sim logic. It reads the latest worker frame from the
 * non-reactive `latestFrame` ref and draws it via `render/canvas.draw`, blending creature
 * motion from the previous frame toward it (`render/interpolate.ts`). The camera
 * lives in a ref (mutated on drag/wheel, read by the rAF loop) so panning/zooming
 * never triggers a React re-render — the only thing that moves is the simulation.
 *
 * Canvas clicks dispatch a worker command chosen by the active tool (Task 3.4):
 * inspect / spawn / delete / move-water. The rAF loop also drives the follow-cam
 * (Task 3.5): it hard-locks the camera to the followed creature and, when that
 * creature vanishes from the frame (death), surfaces a grayscale caption.
 */

import {
  type Camera,
  centerOn,
  fitCamera,
  pan,
  resize,
  screenToWorld,
  setZoom,
  zoomAt,
} from "@render/camera";
import { draw } from "@render/canvas";
import { canBlend, FrameBlend } from "@render/interpolate";
import { appearance } from "@render/palette";
import { latestFrame, useSimStore } from "@store/useSimStore";
import type { RenderFrame } from "@worker/protocol";
import { useEffect, useRef, useState } from "react";
import { registerWorldCanvas } from "./photo";
import { registerView, ZOOM_STEP } from "./view";

/** Pixels the pointer must move before a press counts as a drag (not a click). A little
 * generous so a quick tap with minor jitter still spawns/inspects on the first try. */
const DRAG_THRESHOLD = 8;

/** How much closer than "fit the world" the tour looks at a creature. */
const CLOSE_UP = 4;

/** How far the drawn organism reaches past its body radius (legs/glow) — matches the
 * renderer's own cull factor in `render/canvas.ts`, so clicks agree with what is drawn. */
const DRAWN_EXTENT = 2.8;
/** A press shorter than this (ms) is a tap, allowed to wander up to `TAP_SLOP` pixels and
 * still count as a click — so a quick tap is never swallowed as a pan. */
const TAP_MS = 250;
const TAP_SLOP = 20;
/** Water quanta moved per drought/flood click. */
const WATER_BRUSH_DELTA = 400;
const WATER_BRUSH_RADIUS = 2;
/** Bounds on the expected gap between worker frames that motion is blended over (ms). A
 * frame after a long pause (a single step) still glides in, but never drags for seconds. */
const BLEND_MIN_MS = 16;
const BLEND_MAX_MS = 200;
const DEATH_NOTE_MS = 6000;

interface DeathNote {
  id: number;
  age: number | null;
}

export function SimCanvas(): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const camRef = useRef<Camera | null>(null);
  // The REAL world dims the camera was last fit to (null: only the fallback so far).
  // SimCanvas mounts before the worker posts any frame, so the initial `fitCanvas` fits to
  // the 200×200 fallback; the real world is far larger — re-fit once the first frame lands,
  // and again whenever a world of another size replaces it (an old save, an import).
  const fittedTo = useRef<{ w: number; h: number } | null>(null);
  const [deathNote, setDeathNote] = useState<DeathNote | null>(null);
  // Last-seen age of the followed creature, for the death caption.
  const followAge = useRef<{ id: number; age: number } | null>(null);
  // The followId a death note was already emitted for, so the rAF loop emits it exactly
  // once regardless of when the `setFollow(null)` store write propagates.
  const deathEmittedFor = useRef<number | null>(null);
  // The frame the canvas last drew — blended between worker frames, so it can trail the
  // newest one slightly. Clicks hit-test against this, i.e. against what the player sees.
  const shownFrame = useRef<RenderFrame | null>(null);
  const worldEpoch = useSimStore((s) => s.worldEpoch);

  // The death note is a passing caption: it fades on its own and never outlives the world
  // the creature lived in.
  useEffect(() => {
    if (deathNote === null) return;
    const t = setTimeout(() => setDeathNote(null), DEATH_NOTE_MS);
    return () => clearTimeout(t);
  }, [deathNote]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new world clears the note
  useEffect(() => {
    setDeathNote(null);
    // Ids repeat across worlds, so an age seen in the old one must not be quoted here.
    followAge.current = null;
  }, [worldEpoch]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;

    // What the canvas currently shows, so the loop can skip identical redraws.
    const drawn: {
      frame: RenderFrame | null;
      cam: Camera | null;
      selected: number | null;
      spotlight: number | null;
    } = { frame: null, cam: null, selected: null, spotlight: null };

    const fitCanvas = (): void => {
      // Resizing the backing store clears it — force the next loop to repaint.
      drawn.frame = null;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width;
      const h = rect.height;
      if (camRef.current === null) {
        const f = latestFrame.current;
        camRef.current = fitCamera(f?.worldWidth ?? 200, f?.worldHeight ?? 200, w, h);
        // Only count this as a real fit if a real frame backed it.
        if (f !== null) fittedTo.current = { w: f.worldWidth, h: f.worldHeight };
      } else {
        camRef.current = resize(camRef.current, w, h);
      }
      ctx.fillStyle = "#08080a";
      ctx.fillRect(0, 0, w, h);
    };
    fitCanvas();
    const ro = new ResizeObserver(fitCanvas);
    ro.observe(canvas);
    // A devicePixelRatio change (dragging the window to another display) leaves the
    // element's CSS size alone, so the observer misses it; the window resize does not.
    window.addEventListener("resize", fitCanvas);

    // Motion blending (render/interpolate.ts): the newest worker frame, when it arrived,
    // the expected gap to the next one, and the blend from what was on screen toward it.
    let source: RenderFrame | null = null;
    let arrivedAt = 0;
    let gapMs = BLEND_MIN_MS;
    let blend: FrameBlend | null = null;

    let raf = 0;
    const loop = (now: number): void => {
      const latest = latestFrame.current;
      if (latest !== source) {
        const onScreen = shownFrame.current;
        if (source !== null && latest !== null && onScreen !== null && canBlend(source, latest)) {
          gapMs = Math.min(BLEND_MAX_MS, Math.max(BLEND_MIN_MS, now - arrivedAt));
          blend = new FrameBlend(onScreen, latest);
        } else {
          blend = null;
        }
        source = latest;
        arrivedAt = now;
      }
      const frame = blend !== null ? blend.at((now - arrivedAt) / gapMs) : latest;
      shownFrame.current = frame;
      let cam = camRef.current;
      // Re-fit the camera when a REAL frame first arrives (the mount-time fit used the
      // 200×200 fallback because no frame existed yet) or the world's size changes.
      // Guarded so pan/zoom/resize within one world are never clobbered.
      const fitted = fittedTo.current;
      if (
        frame !== null &&
        cam !== null &&
        (fitted === null || fitted.w !== frame.worldWidth || fitted.h !== frame.worldHeight)
      ) {
        cam = fitCamera(frame.worldWidth, frame.worldHeight, cam.viewW, cam.viewH);
        camRef.current = cam;
        fittedTo.current = { w: frame.worldWidth, h: frame.worldHeight };
      }
      if (frame !== null && cam !== null) {
        // Follow-cam: lock onto the followed creature, or announce its death.
        const followId = useSimStore.getState().followId;
        if (followId !== null) {
          const c = frame.creatures;
          let found = -1;
          for (let i = 0; i < c.count; i++) {
            if ((c.ids[i] as number) === followId) {
              found = i;
              break;
            }
          }
          if (found >= 0) {
            followAge.current = { id: followId, age: c.age[found] as number };
            const x = c.x[found] as number;
            const y = c.y[found] as number;
            // Keep the same camera while it isn't moving, so a paused follow draws nothing.
            if (x !== cam.cx || y !== cam.cy) cam = centerOn(cam, x, y);
            camRef.current = cam;
            // This follow is live → re-arm the death note. Without this, re-following an
            // id whose death note already fired (e.g. an id that recurs after a world
            // swap, since this component stays mounted) would suppress the note AND never
            // release the lock, leaving the camera stuck.
            deathEmittedFor.current = null;
          } else if (deathEmittedFor.current !== followId) {
            // The followed creature is gone → death caption once, then release the lock.
            // The ref guard makes this fire exactly once even if `setFollow(null)` hasn't
            // propagated to `getState().followId` by the next frame.
            deathEmittedFor.current = followId;
            // Only quote an age last seen for *this* id: a follow that never appeared in a
            // frame has no age of its own, and must not borrow the previous follow's.
            const seen = followAge.current;
            setDeathNote({
              id: followId,
              age: seen !== null && seen.id === followId ? Math.round(seen.age) : null,
            });
            useSimStore.getState().setFollow(null);
          }
        }
        // Read the selection non-reactively (this is a rAF loop, not a render pass): the
        // creature the inspector has open, else the one the camera is locked to.
        const s = useSimStore.getState();
        const selected =
          s.inspected !== null && s.inspectedGoneAt === null ? s.inspected.id : s.followId;
        // A frame repaints the whole viewport, so an unchanged frame, camera and selection
        // would draw identical pixels — skip it (a paused world then costs nothing).
        if (
          frame !== drawn.frame ||
          cam !== drawn.cam ||
          selected !== drawn.selected ||
          s.spotlight !== drawn.spotlight
        ) {
          draw(frame, ctx, cam, selected, s.spotlight);
          drawn.frame = frame;
          drawn.cam = cam;
          drawn.selected = selected;
          drawn.spotlight = s.spotlight;
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    // Wheel zoom is registered natively because React's wheel listener is passive, and
    // only a non-passive listener can stop a trackpad pinch (ctrl+wheel) from zooming the
    // whole page instead of the world.
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const cam = camRef.current;
      if (cam === null) return;
      const rect = canvas.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      camRef.current = zoomAt(cam, factor, e.clientX - rect.left, e.clientY - rect.top);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    registerWorldCanvas(canvas);

    return () => {
      registerWorldCanvas(null);
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", fitCanvas);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, []);

  // ── Pointer interaction ────────────────────────────────────────────────────────
  // Every pointer currently down, by id: one pans, two pinch-zoom about their midpoint.
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  // The gesture that may still end as a click: only a single pointer that never became a
  // pinch. `moved` is the total screen distance travelled.
  const press = useRef<{ moved: number; t: number; click: boolean } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    // Only a plain press uses the tool; a right-click (ctrl-click on a Mac) must not.
    if (e.button !== 0 || e.ctrlKey) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // setPointerCapture can throw for synthetic events; harmless.
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      press.current = { moved: 0, t: performance.now(), click: true };
    } else if (press.current !== null) {
      press.current.click = false;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const prev = pointers.current.get(e.pointerId);
    const cam = camRef.current;
    if (prev === undefined || cam === null) return;
    const next = { x: e.clientX, y: e.clientY };
    if (pointers.current.size >= 2) {
      const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
      pointers.current.set(e.pointerId, next);
      if (other === undefined) return;
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      const rect = e.currentTarget.getBoundingClientRect();
      // Pan by the midpoint's motion, then zoom about the new midpoint.
      const moved = pan(cam, (next.x - prev.x) / 2, (next.y - prev.y) / 2);
      camRef.current =
        before > 0
          ? zoomAt(
              moved,
              after / before,
              (next.x + other.x) / 2 - rect.left,
              (next.y + other.y) / 2 - rect.top,
            )
          : moved;
      breakFollow();
      return;
    }
    pointers.current.set(e.pointerId, next);
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const p = press.current;
    if (p !== null) p.moved += Math.abs(dx) + Math.abs(dy);
    camRef.current = pan(cam, dx, dy);
    // Only a deliberate drag frees a follow-locked camera; the jitter of a click doesn't.
    if (p === null || p.moved >= DRAG_THRESHOLD) breakFollow();
  };

  const breakFollow = (): void => {
    const s = useSimStore.getState();
    if (s.touring) s.setTouring(false);
    if (s.followId !== null) s.setFollow(null);
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    pointers.current.delete(e.pointerId);
    press.current = null;
  };

  /**
   * Index of the creature whose DRAWN body contains a world point, or -1 if none.
   *
   * Hit-testing must match what the renderer actually draws. A flat radius picks by centre
   * distance against a constant, so clicks on a big creature's head, tail or legs miss
   * entirely (the organism reaches ~2.8× its body radius — the same figure `canvas.ts`
   * culls by — which is ~15 world units for a max-size creature against a flat ~7), and a
   * small creature whose centre happens to be nearer wins over a large one whose body is
   * genuinely under the cursor. Clicking a creature is the primary interaction in the app,
   * so score each candidate against its own drawn extent and use centre distance only to
   * break ties between overlapping bodies.
   */
  const nearestCreature = (wx: number, wy: number, slack: number): number | null => {
    // Hit-test what is on screen (the blended frame), not the newest frame behind it.
    const frame = shownFrame.current ?? latestFrame.current;
    if (frame === null) return null;
    const c = frame.creatures;
    let best = -1;
    let bestD2 = Number.POSITIVE_INFINITY;
    for (let i = 0; i < c.count; i++) {
      const ddx = (c.x[i] as number) - wx;
      const ddy = (c.y[i] as number) - wy;
      const d2 = ddx * ddx + ddy * ddy;
      const reach = appearance(c, i).radius * DRAWN_EXTENT + slack;
      if (d2 > reach * reach) continue;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = i;
      }
    }
    return best >= 0 ? (c.ids[best] as number) : null;
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    pointers.current.delete(e.pointerId);
    const p = press.current;
    if (pointers.current.size > 0) return; // the rest of a pinch is still down
    press.current = null;
    const cam = camRef.current;
    const frame = latestFrame.current;
    if (p === null || !p.click || cam === null || frame === null) return;
    // A quick tap tolerates a little more wander than a slow press, so spawn/inspect
    // land on the first tap — but a fast swipe still travels too far to be a click.
    const quickTap = performance.now() - p.t < TAP_MS;
    if (p.moved >= (quickTap ? TAP_SLOP : DRAG_THRESHOLD)) return; // a pan, not a click

    const rect = e.currentTarget.getBoundingClientRect();
    const [wx, wy] = screenToWorld(cam, e.clientX - rect.left, e.clientY - rect.top);
    const store = useSimStore.getState();
    // Slack in world units so a near-miss still lands, on top of each creature's own
    // drawn extent (see `nearestCreature`). Scales with zoom so it stays a constant
    // number of screen pixels.
    const hitRadius = 6 / cam.zoom;

    switch (store.tool) {
      case "inspect": {
        const id = nearestCreature(wx, wy, hitRadius);
        if (id !== null) store.inspect(id);
        break;
      }
      case "delete": {
        const id = nearestCreature(wx, wy, hitRadius);
        if (id !== null) store.remove(id);
        break;
      }
      case "spawn": {
        if (wx < 0 || wy < 0 || wx > frame.worldWidth || wy > frame.worldHeight) break;
        // Spawn a LARGE, well-endowed, low-metabolism creature at the click so it is easy
        // to see and survives long enough to inspect (the worker auto-inspects it). The
        // camera is intentionally NOT moved — the view stays where the user put it.
        store.spawn({
          x: wx,
          y: wy,
          traits: { size: 8, speed: 4, diet: 0.3, metabolism: 0.7, senseRadius: 25 },
          hue: Math.floor((wx / frame.worldWidth) * 360),
          energy: 900,
          hydration: 400,
        });
        break;
      }
      case "paintWaterDown":
      case "paintWaterUp": {
        const cell = cellIndexOfFrame(
          frame.gridCols,
          frame.gridRows,
          frame.worldWidth,
          frame.worldHeight,
          wx,
          wy,
        );
        const delta = store.tool === "paintWaterDown" ? -WATER_BRUSH_DELTA : WATER_BRUSH_DELTA;
        store.paint("water", cell, delta, WATER_BRUSH_RADIUS);
        break;
      }
    }
  };

  // On-screen zoom controls (the wheel is not discoverable, esp. on trackpads). These
  // zoom about the canvas center and refit to the world, mutating the same camera ref
  // the rAF loop reads — so no React re-render is needed.
  const zoomByCenter = (factor: number): void => {
    const cam = camRef.current;
    if (cam === null) return;
    camRef.current = zoomAt(cam, factor, cam.viewW / 2, cam.viewH / 2);
  };
  const fitToWorld = (): void => {
    const cam = camRef.current;
    const frame = latestFrame.current;
    if (cam === null) return;
    camRef.current = fitCamera(
      frame?.worldWidth ?? 200,
      frame?.worldHeight ?? 200,
      cam.viewW,
      cam.viewH,
    );
  };

  const closeUp = (): void => {
    const cam = camRef.current;
    const frame = latestFrame.current;
    if (cam === null || frame === null) return;
    const fit = fitCamera(frame.worldWidth, frame.worldHeight, cam.viewW, cam.viewH);
    camRef.current = setZoom(cam, Math.max(cam.zoom, fit.zoom * CLOSE_UP));
  };

  // These handlers only touch refs, so registering the first render's copies is enough.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    registerView({ zoom: zoomByCenter, fit: fitToWorld, closeUp });
    return () => registerView(null);
  }, []);

  return (
    <>
      <canvas
        ref={canvasRef}
        className="h-full w-full cursor-crosshair touch-none select-none"
        role="img"
        aria-label="the living world — creatures, plants, water and nests seen from above"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      />

      {/* Zoom controls — makes zoom discoverable (the wheel alone is not). */}
      <div className="panel absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 translate-y-0 items-center gap-0.5 p-0.5 sm:left-auto sm:right-4 sm:translate-x-0">
        <button
          type="button"
          onClick={() => zoomByCenter(1 / ZOOM_STEP)}
          className="btn-ghost tabular h-7 w-7 text-base leading-none"
          title="Zoom out"
          aria-label="zoom out"
        >
          −
        </button>
        <button
          type="button"
          onClick={fitToWorld}
          className="btn-ghost px-2 py-1 text-[10px] uppercase tracking-widest"
          title="Fit the whole world in view"
          aria-label="fit world"
        >
          fit
        </button>
        <button
          type="button"
          onClick={() => zoomByCenter(ZOOM_STEP)}
          className="btn-ghost tabular h-7 w-7 text-base leading-none"
          title="Zoom in"
          aria-label="zoom in"
        >
          +
        </button>
      </div>

      {deathNote !== null && (
        <div className="panel tabular pointer-events-auto absolute bottom-52 left-1/2 z-20 sm:bottom-28 flex -translate-x-1/2 items-center gap-3 px-3 py-1.5 text-xs text-[var(--fg-dim)]">
          <span>
            creature #{deathNote.id} gone
            {deathNote.age !== null && ` · age ${deathNote.age.toLocaleString("en-US")}`}
          </span>
          <button
            type="button"
            onClick={() => setDeathNote(null)}
            className="text-[var(--fg-mute)] hover:text-[var(--fg)]"
            aria-label="dismiss"
          >
            ✕
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Grid cell index for a world position, using the frame's grid resolution — mirrors
 * `worker/commands.cellIndexOf` (which needs a full `World`). The worker re-validates
 * the cell against its own bounds, so an edge case is clamped there too.
 */
function cellIndexOfFrame(
  gridCols: number,
  gridRows: number,
  worldW: number,
  worldH: number,
  x: number,
  y: number,
): number {
  const col = Math.min(gridCols - 1, Math.max(0, Math.floor((x / worldW) * gridCols)));
  const row = Math.min(gridRows - 1, Math.max(0, Math.floor((y / worldH) * gridRows)));
  return row * gridCols + col;
}
