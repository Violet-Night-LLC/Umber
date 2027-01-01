/**
 * Pure zoom/crop logic for source rendering.
 *
 * Kinera renders sources with aspect-fit (letterbox), so a wide-angle lens —
 * especially a GoPro in webcam mode — shows its full distorted field of view,
 * with barrel distortion strongest at the edges (the "fisheye" look). Zoom
 * crops a centered sub-rectangle of the source (the least-distorted region) and
 * scales it into the same fitted rectangle, taming the fisheye without touching
 * the camera — which matters because a GoPro in webcam mode exposes no FOV menu.
 *
 * This module is pure (no DOM) so it can be unit-tested with node:test. The
 * canvas glue lives in App.tsx `drawSource`, which calls `computeZoomCrop`.
 */

export interface SourceCrop {
  /** X offset of the crop rectangle, in source pixels. */
  sx: number;
  /** Y offset of the crop rectangle, in source pixels. */
  sy: number;
  /** Width of the crop rectangle, in source pixels. */
  sw: number;
  /** Height of the crop rectangle, in source pixels. */
  sh: number;
}

/**
 * Compute a centered crop rectangle for a source at the given zoom.
 *
 * - `zoom === 1` returns the full frame (`sx=0, sy=0, sw=sourceWidth, sh=sourceHeight`).
 * - `zoom > 1` crops symmetrically from all edges and magnifies the centre:
 *   `sw = sourceWidth / zoom`, `sh = sourceHeight / zoom`.
 * - The crop preserves the source aspect ratio (`sw/sh === sourceWidth/sourceHeight`),
 *   so it can be drawn into any rectangle fitted to the source without distortion.
 * - Values are clamped: a non-finite or `< 1` zoom is treated as `1`, and the crop
 *   always stays within the source bounds.
 */
export function computeZoomCrop(
  sourceWidth: number,
  sourceHeight: number,
  zoom: number
): SourceCrop {
  const w = Math.max(1, sourceWidth);
  const h = Math.max(1, sourceHeight);
  const z = Number.isFinite(zoom) ? Math.max(1, zoom) : 1;
  const sw = w / z;
  const sh = h / z;
  const sx = (w - sw) / 2;
  const sy = (h - sh) / 2;
  return { sx, sy, sw, sh };
}

/** A fully-resolved source draw: which part of the source to read, and where to put it. */
/**
 * Aspect-fit destination rectangle, independent of zoom/crop.
 *
 * The largest rect that fits inside the cell (x, y, cellW, cellH) while
 * preserving the source aspect ratio (letterbox / pillarbox), centered in the
 * cell. This is *where* the (possibly cropped) source lands on the canvas;
 * pairing it with any crop rect lets auto-framing re-target the crop without
 * moving the on-screen destination.
 */
export interface FitRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export function computeFitRect(
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  cellW: number,
  cellH: number,
): FitRect {
  const elW = Math.max(1, sourceWidth);
  const elH = Math.max(1, sourceHeight);

  const srcAspect = elW / elH;
  const targetAspect = cellW / Math.max(1, cellH);
  let dw = cellW;
  let dh = cellH;
  let dx = x;
  let dy = y;
  if (srcAspect > targetAspect) {
    // Source wider than cell -> fit by width, pillarbox.
    dh = cellW / srcAspect;
    dy = y + (cellH - dh) / 2;
  } else {
    // Source taller (or equal) -> fit by height, letterbox.
    dw = cellH * srcAspect;
    dx = x + (cellW - dw) / 2;
  }
  return { dx, dy, dw, dh };
}

export interface SourceDrawRect {
  /** Source crop region (sx, sy, sw, sh) in source pixels. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Destination rectangle (dx, dy, dw, dh) on the output canvas. */
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Resolve a source draw into a crop + destination rectangle, combining two steps:
 *
 * 1. **Aspect-fit** the source into the target cell (letterbox / pillarbox), exactly
 *    as Kinera's renderer has always done — the fitted rect is `dx, dy, dw, dh`.
 * 2. **Center-crop** the source at the given `zoom` (via {@link computeZoomCrop}), so
 *    the drawn region is `sx, sy, sw, sh` and is magnified into the same fitted rect.
 *
 * The crop preserves the source aspect ratio, so `dw/dh === sw/sh` and the result is
 * never stretched. At `zoom === 1` the crop is the full frame, reproducing the
 * previous letterbox/pillarbox behaviour exactly.
 */
export function computeSourceDraw(
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  cellW: number,
  cellH: number,
  zoom: number
): SourceDrawRect {
  const elW = Math.max(1, sourceWidth);
  const elH = Math.max(1, sourceHeight);
  // Step 1: aspect-fit into the cell (matches the renderer's letterbox/pillarbox math).
  const srcAspect = elW / elH;
  const targetAspect = cellW / Math.max(1, cellH);
  let dw = cellW;
  let dh = cellH;
  let dx = x;
  let dy = y;
  if (srcAspect > targetAspect) {
    // Source is wider than the cell -> letterbox (bars top/bottom).
    dh = cellW / srcAspect;
    dy = y + (cellH - dh) / 2;
  } else {
    // Source is taller (or equal) -> pillarbox (bars left/right).
    dw = cellH * srcAspect;
    dx = x + (cellW - dw) / 2;
  }
  // Step 2: centered crop of the source at the given zoom.
  const crop = computeZoomCrop(elW, elH, zoom);
  return { sx: crop.sx, sy: crop.sy, sw: crop.sw, sh: crop.sh, dx, dy, dw, dh };
}