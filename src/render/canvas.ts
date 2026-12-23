/**
 * canvas.ts — draw(frame, ctx, camera): render one snapshot to a 2D canvas.
 *
 * A pure function of a `RenderFrame` (+ ctx + camera) — no sim logic, no store, no
 * React. Swapping to WebGL later touches only this folder (SPEC.md §Architecture).
 *
 * Visual Design rules enforced here (SPEC.md §Visual Design):
 *  - Every frame repaints the whole viewport, so drawing the same frame twice gives
 *    the same pixels — the canvas can skip redraws while nothing changes.
 *  - Day/night: a single translucent overlay derived from `frame.light`.
 *  - The world is the only saturated thing; plants/corpses are muted, creatures
 *    carry the only vivid color (from palette.ts).
 *  - Nothing eases or bounces — the only motion is the simulation advancing.
 */

import { FLASH_TICKS, type RenderFrame } from "@worker/protocol";
import { type Camera, worldToScreen, worldToScreenX, worldToScreenY } from "./camera";
import { type Appearance, appearance } from "./palette";

/** The void around the world rectangle. */
const BACKGROUND = "#08080a";
/** Plant mark base color (muted green, low chroma — chrome-adjacent, not vivid). */
const PLANT_COLOR = "hsl(130 30% 42%)";
/** Corpse mark color (desaturated warm gray — distinct from plants and creatures). */
const CORPSE_COLOR = "hsl(28 18% 46%)";
/** Above this live-creature count, drop the rich per-creature glow/gradient path so a
 * dense world stays at frame rate (the flat silhouette still conveys all the genome
 * channels). Tuned to comfortably exceed the default creature cap. */
const RICH_RENDER_MAX = 220;
/** Opacity of creatures outside the spotlit bloodline — faded, but still there. */
const SPOTLIGHT_DIM_ALPHA = 0.22;

/** Muted per-biome fill colors (chrome-adjacent; creatures remain the vivid focus).
 * Index by `Biome` enum value: 0 Water, 1 Grassland, 2 Forest, 3 Barren, 4 Rock.
 * Tuned a touch richer/warmer than the original flat tones so the world looks like an
 * inviting living map, while staying dark and low-chroma enough that the vivid,
 * lineage-hued creatures remain the clear focus (SPEC.md §Visual Design). */
const BIOME_RGB: readonly (readonly [number, number, number])[] = [
  [28, 66, 96], // water — deep teal-blue (leans toward the chrome accent)
  [44, 70, 48], // grassland — soft meadow green
  [30, 52, 38], // forest — deeper canopy green
  [78, 68, 48], // barren — warm dry earth
  [56, 58, 64], // rock — cool slate gray
];
/** The pooled-water tint laid over a cell's biome colour. */
const WATER_TINT = [58, 130, 190] as const;

/** Pixel colour (RGBA bytes) of one terrain cell: its biome, brightened where water
 * genuinely pools so drought/flood read as changes. Only wet cells are tinted, so land
 * stays clean. */
export function terrainPixel(biome: number, water: number): [number, number, number, number] {
  const base = BIOME_RGB[biome] ?? (BIOME_RGB[1] as readonly [number, number, number]);
  if (!(water > 0.55)) return [base[0], base[1], base[2], 255];
  const a = 0.05 + 0.3 * Math.min(1, (water - 0.55) / 0.45);
  return [
    Math.round(base[0] * (1 - a) + WATER_TINT[0] * a),
    Math.round(base[1] * (1 - a) + WATER_TINT[1] * a),
    Math.round(base[2] * (1 - a) + WATER_TINT[2] * a),
    255,
  ];
}

/**
 * The terrain as a one-pixel-per-cell bitmap, rebuilt only when a new frame arrives.
 * Drawing it is then a single scaled `drawImage` instead of one or two `fillRect`s per
 * cell (~30k on the default grid) every animation frame, and cells can no longer show
 * hairline seams where neighbouring rects meet at fractional screen coordinates.
 */
interface TerrainLayer {
  // Keyed on the water grid, not the frame: an interpolated frame shares its source's grids.
  water: Float32Array | null;
  canvas: OffscreenCanvas | HTMLCanvasElement | null;
  pixels: ImageData | null;
}

const terrainLayer: TerrainLayer = { water: null, canvas: null, pixels: null };

function makeLayerCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement | null {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  if (typeof document === "undefined") return null;
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el;
}

function terrainBitmap(frame: RenderFrame): OffscreenCanvas | HTMLCanvasElement | null {
  const { gridCols, gridRows, biome, water } = frame;
  const layer = terrainLayer;
  if (layer.water === water) return layer.canvas;
  if (
    layer.canvas === null ||
    layer.canvas.width !== gridCols ||
    layer.canvas.height !== gridRows
  ) {
    layer.canvas = makeLayerCanvas(gridCols, gridRows);
    layer.pixels = null;
  }
  const lctx = layer.canvas?.getContext("2d") as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null
    | undefined;
  if (layer.canvas === null || lctx === null || lctx === undefined) return null;
  layer.pixels ??= lctx.createImageData(gridCols, gridRows);
  const data = layer.pixels.data;
  const cells = gridCols * gridRows;
  for (let i = 0; i < cells; i++) {
    const px = terrainPixel(biome[i] as number, water[i] as number);
    const o = i * 4;
    data[o] = px[0];
    data[o + 1] = px[1];
    data[o + 2] = px[2];
    data[o + 3] = px[3];
  }
  lctx.putImageData(layer.pixels, 0, 0);
  layer.water = water;
  return layer.canvas;
}

/** Terrain underlay: the cached cell bitmap stretched over the world rectangle with
 * smoothing off, so each cell stays a crisp block. Drawn under plants/creatures. */
function drawTerrain(ctx: CanvasRenderingContext2D, frame: RenderFrame, cam: Camera): void {
  if (frame.gridCols <= 0 || frame.gridRows <= 0) return;
  const bitmap = terrainBitmap(frame);
  if (bitmap === null) return;
  const [x0, y0] = worldToScreen(cam, 0, 0);
  const [x1, y1] = worldToScreen(cam, frame.worldWidth, frame.worldHeight);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}

/** Draw the world-bounds rectangle so the walled arena edge is legible. */
function drawBounds(ctx: CanvasRenderingContext2D, frame: RenderFrame, cam: Camera): void {
  const [x0, y0] = worldToScreen(cam, 0, 0);
  const [x1, y1] = worldToScreen(cam, frame.worldWidth, frame.worldHeight);
  ctx.save();
  ctx.strokeStyle = "rgba(120, 120, 130, 0.35)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}

/**
 * Draw a single creature as a procedural ORGANISM (Living World Phase 2) — a body plan
 * grown entirely from the genome: a streamlined body (roundness ← diet), lateral fins +
 * a trailing tail (← speed), dorsal armor plates (← armor), toxicity warning spots, a
 * forward head with an eye, plus the hue/energy color and age ring. Nothing is designed;
 * every part is a function of `Appearance`, so evolution drives the look.
 *
 * `rich` is the full organism; the low-detail fallback (under density / tiny on screen)
 * is a simple oriented blob so a packed world holds frame rate.
 */
function drawCreature(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  heading: number,
  r: number,
  a: Appearance,
  rich: boolean,
): void {
  // Work in a body-local frame: +x = forward, +y = right. Far simpler and cheaper than
  // rotating every vertex by hand, and keeps the part math readable.
  ctx.save();
  ctx.translate(sx, sy);
  ctx.rotate(heading);

  if (!rich || r <= 2) {
    // Low-detail fallback: an oriented teardrop blob (still shows facing + color).
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.2, r * 0.85, 0, 0, Math.PI * 2);
    ctx.fillStyle = a.fill;
    ctx.fill();
    ctx.restore();
    return;
  }

  // A land-capable organism (NOT a fish): a rounded torso with a distinct head and a
  // pair-row of little legs; a short tail nub, not a swimmer's fin. `roundness` (←diet)
  // fattens the torso; leg count/length (←speed) says how mobile it is.
  const torso = r; // torso half-radius (roundish)
  const torsoLen = r * (1.05 + 0.25 * a.roundness); // forward half-length
  const torsoWide = r * (0.7 + 0.35 * a.roundness); // lateral half-width

  // 1. Bioluminescent glow halo behind everything.
  {
    const g = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 2.2);
    g.addColorStop(0, a.glow);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r * 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 2. Legs — pairs of little limbs along the flanks (count + length ← speed). Drawn
  //    under the torso so they read as limbs poking out, not fins.
  {
    const legPairs = a.legPairs;
    const legLen = torsoWide * (0.5 + a.legLength);
    ctx.strokeStyle = a.stroke;
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(1, r * 0.16);
    for (let p = 0; p < legPairs; p++) {
      // Distribute pairs from just behind the head to the rear.
      const t = legPairs === 1 ? 0.5 : p / (legPairs - 1);
      const lx = torsoLen * 0.5 - t * torsoLen * 1.4;
      for (const side of [-1, 1] as const) {
        const rootY = side * torsoWide * 0.7;
        // Slight backward splay so legs read as mid-stride, not spokes.
        const tipX = lx - legLen * 0.35;
        const tipY = side * (torsoWide + legLen);
        ctx.beginPath();
        ctx.moveTo(lx, rootY);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
      }
    }
  }

  // 3. Tail nub — a short stub at the back (small; not a propulsion fin).
  {
    const tx = -torsoLen;
    const tl = torso * (0.35 + 0.35 * a.tailLength);
    ctx.beginPath();
    ctx.moveTo(tx, -torso * 0.28);
    ctx.quadraticCurveTo(tx - tl, 0, tx, torso * 0.28);
    ctx.closePath();
    ctx.fillStyle = a.fill;
    ctx.fill();
  }

  // 4. Torso — a rounded oval body, lit gradient (highlight top-front → base fill).
  ctx.beginPath();
  ctx.ellipse(-torso * 0.05, 0, torsoLen, torsoWide, 0, 0, Math.PI * 2);
  {
    const bg = ctx.createRadialGradient(torsoLen * 0.3, -torsoWide * 0.4, r * 0.1, 0, 0, torsoLen);
    bg.addColorStop(0, a.highlight);
    bg.addColorStop(1, a.fill);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = a.stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 5. Dorsal armor plates along the back ridge (count/size ← armor).
  if (a.plates > 0) {
    ctx.fillStyle = a.stroke;
    for (let p = 0; p < a.plates; p++) {
      const t = a.plates === 1 ? 0.5 : p / (a.plates - 1);
      const px = torsoLen * 0.5 - t * torsoLen * 1.1;
      const ph = torsoWide * a.plateSize;
      ctx.beginPath();
      ctx.moveTo(px + ph * 0.6, 0);
      ctx.lineTo(px, -ph);
      ctx.lineTo(px - ph * 0.6, 0);
      ctx.closePath();
      ctx.fill();
    }
  }

  // 6. Toxicity warning spots — bright dots along the flanks.
  if (a.toxic) {
    ctx.fillStyle = "rgba(245, 240, 120, 0.9)";
    for (const side of [-1, 1] as const) {
      for (let s = 0; s < 3; s++) {
        const px = torsoLen * 0.3 - s * torsoLen * 0.35;
        ctx.beginPath();
        ctx.arc(px, side * torsoWide * 0.45, Math.max(0.8, r * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 7. Head — a smaller rounded lobe at the front + an eye, so it reads as a facing
  //    creature with a head distinct from the torso.
  {
    const hx = torsoLen * 0.85;
    const hr = torso * 0.55;
    ctx.beginPath();
    ctx.ellipse(hx, 0, hr, hr * 0.85, 0, 0, Math.PI * 2);
    ctx.fillStyle = a.fill;
    ctx.fill();
    ctx.strokeStyle = a.stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
    if (r > 3) {
      const ex = hx + hr * 0.25;
      const er = Math.max(1, r * 0.16);
      ctx.beginPath();
      ctx.arc(ex, -hr * 0.25, er, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(10, 12, 18, 0.92)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ex - er * 0.3, -hr * 0.25 - er * 0.3, Math.max(0.5, er * 0.4), 0, Math.PI * 2);
      ctx.fillStyle = "rgba(235, 240, 255, 0.9)";
      ctx.fill();
    }
  }

  ctx.restore();

  // 8. Age ring — a faint circle in screen space (drawn after restore, centered on sx,sy).
  if (a.ageRing > 0.02) {
    ctx.save();
    ctx.strokeStyle = `rgba(230, 230, 235, ${a.ageRing.toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(sx, sy, r * 1.7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

/** The parts that move only with a new worker frame or the camera: ground and plants. */
function paintBackdrop(ctx: CanvasRenderingContext2D, frame: RenderFrame, cam: Camera): void {
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, cam.viewW, cam.viewH);
  drawTerrain(ctx, frame, cam);
  drawBounds(ctx, frame, cam);

  // Plants — soft rounded dots (SPEC.md: fields/plants recede; creatures dominate). Round
  // (not square pixels) so they read as organic growth/foliage, and a vigor-scaled radius
  // + alpha so a lush patch looks alive while a barely-grown seed stays faint.
  const p = frame.plants;
  ctx.fillStyle = PLANT_COLOR;
  for (let i = 0; i < p.count; i++) {
    const sx = worldToScreenX(cam, p.x[i] as number);
    const sy = worldToScreenY(cam, p.y[i] as number);
    if (sx < -8 || sy < -8 || sx > cam.viewW + 8 || sy > cam.viewH + 8) continue;
    const frac = p.energyFrac[i] as number;
    const r = 0.9 + 1.5 * frac;
    ctx.globalAlpha = 0.3 + 0.4 * frac;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/**
 * The painted backdrop, at the canvas's own resolution. Motion blending redraws several
 * times per worker frame, and tens of thousands of plant dots are most of the cost of a
 * redraw, so between frames the backdrop is copied instead of painted again.
 */
const backdrop: {
  canvas: OffscreenCanvas | HTMLCanvasElement | null;
  plants: RenderFrame["plants"] | null;
  cam: Camera | null;
} = { canvas: null, plants: null, cam: null };

function drawBackdrop(ctx: CanvasRenderingContext2D, frame: RenderFrame, cam: Camera): void {
  const { width, height } = ctx.canvas;
  const b = backdrop;
  if (b.canvas === null || b.canvas.width !== width || b.canvas.height !== height) {
    b.canvas = width > 0 && height > 0 ? makeLayerCanvas(width, height) : null;
    b.plants = null;
  }
  const layer = b.canvas?.getContext("2d") as CanvasRenderingContext2D | null | undefined;
  if (b.canvas === null || layer === null || layer === undefined) {
    paintBackdrop(ctx, frame, cam);
    return;
  }
  if (b.plants !== frame.plants || b.cam !== cam) {
    layer.setTransform(ctx.getTransform());
    paintBackdrop(layer, frame, cam);
    b.plants = frame.plants;
    b.cam = cam;
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(b.canvas, 0, 0);
  ctx.restore();
}

/**
 * Draw the whole frame. Order: background → terrain → bounds → plants → corpses →
 * nests → creatures → selection ring → event flashes → day/night overlay. Culls
 * anything off the viewport.
 *
 * `selectedId` (the inspected or followed creature) gets a ring so clicking something
 * actually points at it — without one, opening the inspector tells you about a creature
 * you then have to find again by eye in a crowd.
 *
 * `spotlight` (a lineage root id) dims every creature outside that bloodline, so its
 * members stand out as a group wherever they have spread.
 */
export function draw(
  frame: RenderFrame,
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  selectedId: number | null = null,
  spotlight: number | null = null,
): void {
  drawBackdrop(ctx, frame, cam);

  // Corpses — soft faded diamonds that read as "a fallen creature" rather than UI noise:
  // a translucent warm-gray fill so they clearly differ from both plants and the vivid
  // living creatures, and fade as they decay (energyFrac → 0).
  const co = frame.corpses;
  for (let i = 0; i < co.count; i++) {
    const sx = worldToScreenX(cam, co.x[i] as number);
    const sy = worldToScreenY(cam, co.y[i] as number);
    if (sx < -8 || sy < -8 || sx > cam.viewW + 8 || sy > cam.viewH + 8) continue;
    const frac = co.energyFrac[i] as number;
    const r = 2.2 + 2.2 * frac;
    ctx.save();
    ctx.globalAlpha = 0.4 + 0.4 * frac;
    ctx.fillStyle = CORPSE_COLOR;
    ctx.translate(sx, sy);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-r / 2, -r / 2, r, r);
    ctx.restore();
  }
  ctx.globalAlpha = 1;

  // Nests (Society) — emergent homes, under creatures so agents draw on top of them.
  drawNests(ctx, frame, cam); // ctx-first, matching drawTerrain/drawBounds

  // Creatures — the vivid, glowing focus of the scene. The prettier "rich" path
  // (gradient body + glow + tapered spikes) is disabled under density so a packed world
  // holds frame rate; above the threshold we fall back to the flat silhouette.
  const c = frame.creatures;
  const rich = c.count <= RICH_RENDER_MAX;
  for (let i = 0; i < c.count; i++) {
    const sx = worldToScreenX(cam, c.x[i] as number);
    const sy = worldToScreenY(cam, c.y[i] as number);
    const a = appearance(c, i);
    const rPx = Math.max(1.5, a.radius * cam.zoom);
    // Cull against the FULL drawn extent, not the body radius: the organism's legs reach
    // ~2.7·r laterally and the glow halo ~2.2·r, so a bare-radius cull pops large/fast
    // creatures in/out at the viewport edge (limbs/glow still on-screen while the center
    // is culled). Use the larger extent + a few px of ring/floor slack.
    const margin = rPx * 2.8 + 6;
    if (sx < -margin || sy < -margin || sx > cam.viewW + margin || sy > cam.viewH + margin) {
      continue;
    }
    const dimmed = spotlight !== null && (c.lineage[i] as number) !== spotlight;
    ctx.globalAlpha = dimmed ? SPOTLIGHT_DIM_ALPHA : 1;
    // Rich detail only pays off when the creature is big enough on screen to see it.
    drawCreature(ctx, sx, sy, c.heading[i] as number, rPx, a, rich && rPx > 2.5);
    ctx.globalAlpha = 1;

    if (selectedId !== null && (c.ids[i] as number) === selectedId) {
      drawSelection(ctx, sx, sy, rPx);
    }
  }

  drawFlashes(ctx, frame, cam);
  drawDayNight(ctx, cam, frame.light);
}

/**
 * The "you are looking at this one" ring: a bright dashed circle outside the creature's
 * full drawn extent, so it frames the animal instead of covering it.
 */
function drawSelection(ctx: CanvasRenderingContext2D, sx: number, sy: number, rPx: number): void {
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  ctx.lineWidth = 1.25;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.arc(sx, sy, Math.max(7, rPx * 2.2), 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * Births and kills as expanding, fading rings. Drawn above creatures (the point is to
 * catch the eye) but below the day/night tint so they stay part of the scene.
 *
 * A kill is warm and sharp; a birth is cool and soft. Both expand as they fade, which
 * reads as an event rather than as a new object appearing in the world.
 */
function drawFlashes(ctx: CanvasRenderingContext2D, frame: RenderFrame, cam: Camera): void {
  const f = frame.flashes;
  if (f.count === 0) return;
  ctx.save();
  for (let i = 0; i < f.count; i++) {
    const sx = worldToScreenX(cam, f.x[i] as number);
    const sy = worldToScreenY(cam, f.y[i] as number);
    if (sx < -30 || sy < -30 || sx > cam.viewW + 30 || sy > cam.viewH + 30) continue;
    // 0 at birth of the mark → 1 when it should be gone.
    const t = Math.min(1, Math.max(0, (f.age[i] as number) / FLASH_TICKS));
    const alpha = (1 - t) * 0.9;
    if (alpha <= 0.02) continue;
    const r = 3 + t * 12;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = f.kind[i] === 1 ? "rgb(255, 120, 96)" : "rgb(150, 240, 200)";
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draw nests (Society) as small lineage-tinted home markers — a rounded mound whose
 * size and opacity scale with strength, plus a faint territory ring. Pure function of the
 * frame; culls to the viewport. Cheap (a few paths per nest); nest count is bounded by
 * NEST_CAP.
 */
export function drawNests(ctx: CanvasRenderingContext2D, frame: RenderFrame, cam: Camera): void {
  const n = frame.nests;
  for (let i = 0; i < n.count; i++) {
    const sx = worldToScreenX(cam, n.x[i] as number);
    const sy = worldToScreenY(cam, n.y[i] as number);
    const strength = n.strengthFrac[i] as number;
    const r = Math.max(2.5, (3 + 5 * strength) * cam.zoom);
    // Cull against the FULL drawn extent: the territory ring below reaches `r * 1.8`, so a
    // bare `r + 6` margin culls nests whose ring is still on screen (any `r > 7.5`, i.e.
    // essentially every nest at default zoom) and the rings pop in and out while panning.
    // Same correction the creature loop already carries.
    const m = r * 1.8 + 6;
    if (sx < -m || sy < -m || sx > cam.viewW + m || sy > cam.viewH + m) continue;
    const hue = n.hue[i] as number;
    ctx.save();
    // Territory ring — faint, scales with strength.
    ctx.strokeStyle = `hsla(${hue.toFixed(0)}, 45%, 60%, ${(0.15 + 0.2 * strength).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(sx, sy, r * 1.8, 0, Math.PI * 2);
    ctx.stroke();
    // Mound — a filled circle tinted by the owning lineage.
    ctx.fillStyle = `hsla(${hue.toFixed(0)}, 40%, 42%, ${(0.4 + 0.4 * strength).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/**
 * Day/night tint: a single translucent overlay. At noon (`light`=1) it's clear; at
 * night (`light`→0) a cool dark-blue multiply dims and cools the world. One rect,
 * no gradient stops animated — the tint just tracks the sim's clock.
 */
export function drawDayNight(ctx: CanvasRenderingContext2D, cam: Camera, light: number): void {
  // A non-finite `light` must not reach the fill string. `Math.max/min` do NOT clamp NaN
  // (every NaN comparison is false), so it would pass the early-out below and produce
  // `rgba(20, 34, 52, NaN)` — an invalid colour, which the canvas spec says to IGNORE.
  // `fillStyle` would then keep whatever the last draw left set and the `fillRect` would
  // paint the whole viewport opaque, hiding the entire world with no error. Same hazard
  // `palette.ts` guards for `hue`/`energyFrac`.
  const darkness = 1 - Math.max(0, Math.min(1, Number.isFinite(light) ? light : 1));
  if (darkness <= 0.001) return;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  // A soft dusk tint — a deep teal-blue that cools the world without muddying it. The
  // alpha caps low (0.3) so creatures and terrain stay clearly legible at midnight: the
  // point is a calm nocturnal MOOD, not a blackout. Warmer/greener than a flat navy so
  // it reads as "nightfall over a living world," matching the chrome palette.
  ctx.fillStyle = `rgba(20, 34, 52, ${(darkness * 0.3).toFixed(3)})`;
  ctx.fillRect(0, 0, cam.viewW, cam.viewH);
  ctx.restore();
}
