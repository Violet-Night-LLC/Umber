// Background replacement — pure logic (no DOM), unit-testable headlessly.
//
// The renderer (features/background/composite.ts) composites a segmented person
// over a backdrop; this module holds every decision that can be reasoned about
// without a canvas: mode resolution, coverage thresholds, and fit math.

export type BackgroundMode = "none" | "blur" | "image" | "video" | "black" | "white";

export interface BackgroundSettings {
  mode: BackgroundMode;
  /** Blur radius in px, only used by the "blur" mode. */
  blurPx: number;
}

export const DEFAULT_BACKGROUND_SETTINGS: BackgroundSettings = { mode: "none", blurPx: 12 };

export const MIN_BLUR_PX = 2;
export const MAX_BLUR_PX = 40;

/**
 * Below this fraction of person-classified mask pixels the frame is treated as
 * "no person visible" and the source is drawn untouched (pass-through). Stops
 * an empty room from being fully replaced by the backdrop.
 */
export const PASS_THROUGH_COVERAGE = 0.02;

export const BACKGROUND_MODE_LABELS: Record<BackgroundMode, string> = {
  none: "None",
  blur: "Blur",
  image: "Image",
  video: "Video",
  black: "Black",
  white: "White",
};

/** Sources that support background replacement: live camera feeds with a person. */
export function backgroundAppliesTo(sourceId: string): boolean {
  return sourceId === "gopro" || sourceId === "generic";
}

/** Clamp a blur radius into the supported range; non-finite falls back to default. */
export function clampBlurPx(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_BACKGROUND_SETTINGS.blurPx;
  return Math.min(MAX_BLUR_PX, Math.max(MIN_BLUR_PX, Math.round(px)));
}

/**
 * Resolve the mode actually used when drawing. `image`/`video` need a loaded
 * asset; without one they degrade to "none" rather than showing a half-broken
 * frame. All other modes (except "none") always apply.
 */
export function resolveEffectiveMode(
  settings: BackgroundSettings,
  hasAsset: boolean
): BackgroundMode {
  const { mode } = settings;
  if (mode === "none") return "none";
  if ((mode === "image" || mode === "video") && !hasAsset) return "none";
  return mode;
}

/** Fraction of mask pixels classified as person (0..1). */
export function personCoverage(data: ArrayLike<number>, threshold = 0.5): number {
  if (data.length === 0) return 0;
  let person = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] > threshold) person++;
  }
  return person / data.length;
}

/** True when the frame shows (almost) no person — draw the source untouched. */
export function shouldPassThrough(coverage: number): boolean {
  return !Number.isFinite(coverage) || coverage < PASS_THROUGH_COVERAGE;
}

export interface FitRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Scale `srcW x srcH` to COVER a `cellW x cellH` box, centered (cover-crop).
 * `dw`/`dh` may exceed the cell dimensions; the caller is responsible for
 * clipping. Degenerate inputs yield a zero rect.
 */
export function coverFit(srcW: number, srcH: number, cellW: number, cellH: number): FitRect {
  if (srcW <= 0 || srcH <= 0 || cellW <= 0 || cellH <= 0) {
    return { dx: 0, dy: 0, dw: 0, dh: 0 };
  }
  const scale = Math.max(cellW / srcW, cellH / srcH);
  const dw = srcW * scale;
  const dh = srcH * scale;
  return { dx: (cellW - dw) / 2, dy: (cellH - dh) / 2, dw, dh };
}

/**
 * Map a source-pixel crop rect into mask-pixel space. The mask covers the full
 * source frame, so a crop of `sw x sh` at (`sx`, `sy`) in an `elW x elH`
 * element maps proportionally onto a `maskW x maskH` mask.
 */
export function cropMaskSourceRect(
  elW: number,
  elH: number,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maskW: number,
  maskH: number
): FitRect {
  if (elW <= 0 || elH <= 0) {
    return { dx: 0, dy: 0, dw: 0, dh: 0 };
  }
  return {
    dx: (sx / elW) * maskW,
    dy: (sy / elH) * maskH,
    dw: (sw / elW) * maskW,
    dh: (sh / elH) * maskH,
  };
}