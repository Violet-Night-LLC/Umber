// Auto-framing crop math — pure functions, no canvas/DOM.
//
// Given a detected face bounding box, compute a subject-centered crop of the
// source frame (instead of the dead-center crop computeZoomCrop produces), so
// the subject stays framed as they move. Crop *size* still comes from the zoom
// factor (the existing per-source zoom slider = framing tightness); framing
// only re-targets *where* the crop sits. All math is resolution-independent
// and side-effect free, so it is unit-testable without a camera.

import type { SourceCrop } from "../zoom/index.ts";

/** A detected face bounding box, in source-pixel coordinates. */
export interface FaceBox {
  /** Bounding-box center X (source pixels). */
  cx: number;
  /** Bounding-box center Y (source pixels). */
  cy: number;
  /** Bounding-box width (source pixels). */
  w: number;
  /** Bounding-box height (source pixels). */
  h: number;
}

export interface SubjectCropOptions {
  sourceWidth: number;
  sourceHeight: number;
  /** Crop magnification (>= 1). Crop size = source / zoom, same as computeZoomCrop. */
  zoom: number;
  /**
   * Where the face center lands vertically inside the crop, as a fraction of
   * crop height measured from the top (0 = top edge, 1 = bottom edge).
   * Default ~0.45 puts the face slightly above center, leaving natural
   * headroom instead of a dead-center "mugshot" framing.
   */
  verticalBias?: number;
  /** Where the face center lands horizontally (fraction of crop width). Default 0.5. */
  horizontalBias?: number;
}

/** Default vertical placement of the face center within the crop (headroom). */
export const DEFAULT_VERTICAL_BIAS = 0.45;

function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Compute a subject-centered crop for the given face.
 *
 * Crop size mirrors computeZoomCrop (source / zoom). The crop is positioned so
 * the face center sits at (horizontalBias, verticalBias) within it, then
 * clamped so the crop never leaves the source frame. With no (valid) face the
 * result is the dead-center crop, so callers can treat "no detection" as a
 * graceful fallback to the plain zoom.
 */
export function computeSubjectCrop(
  face: FaceBox | null,
  opts: SubjectCropOptions,
): SourceCrop {
  const w = Math.max(1, opts.sourceWidth);
  const h = Math.max(1, opts.sourceHeight);
  const z = Number.isFinite(opts.zoom) ? Math.max(1, opts.zoom) : 1;
  const sw = w / z;
  const sh = h / z;

  if (!face || !Number.isFinite(face.cx) || !Number.isFinite(face.cy)) {
    return { sx: (w - sw) / 2, sy: (h - sh) / 2, sw, sh };
  }

  const vb = clampValue(opts.verticalBias ?? DEFAULT_VERTICAL_BIAS, 0, 1);
  const hb = clampValue(opts.horizontalBias ?? 0.5, 0, 1);

  // Place the face at (hb, vb) inside the crop, clamped to stay in-frame.
  const sx = clampValue(face.cx - hb * sw, 0, Math.max(0, w - sw));
  const sy = clampValue(face.cy - vb * sh, 0, Math.max(0, h - sh));

  return { sx, sy, sw, sh };
}

/**
 * Exponential-smoothing step toward a target crop (called once per rendered
 * frame). `factor` is the fraction of the remaining distance to travel this
 * frame: 0 = hold, 1 = snap. Used to keep auto-framing motion fluid at render
 * rate instead of stepping at the (slower) detection rate.
 */
export function lerpCrop(
  prev: SourceCrop,
  target: SourceCrop,
  factor: number,
): SourceCrop {
  const t = clampValue(factor, 0, 1);
  return {
    sx: prev.sx + (target.sx - prev.sx) * t,
    sy: prev.sy + (target.sy - prev.sy) * t,
    sw: prev.sw + (target.sw - prev.sw) * t,
    sh: prev.sh + (target.sh - prev.sh) * t,
  };
}