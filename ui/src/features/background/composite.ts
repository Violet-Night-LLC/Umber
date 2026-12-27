// Canvas compositing for background replacement.
//
// Every camera cell in the preview goes through here before the plain zoom
// draw: the segmented person is kept, and the area behind them is replaced by
// a blur of the same frame, an image/video backdrop, or a flat black/white
// fill. The preview canvas is what recording captures (canvas.captureStream),
// so effects flow into saved recordings automatically.

import { computeFitRect, computeZoomCrop, type SourceCrop } from "../zoom/index.ts";
import {
  coverFit,
  cropMaskSourceRect,
  resolveEffectiveMode,
  shouldPassThrough,
  type BackgroundSettings,
} from "./index.ts";
import type { PersonMask } from "./segmenter.ts";

export interface BackgroundAsset {
  el: HTMLImageElement | HTMLVideoElement;
  ready: boolean;
}

export interface ComposeOptions {
  ctx: CanvasRenderingContext2D;
  /** The camera element being drawn (always a video for eligible sources). */
  el: HTMLVideoElement;
  elW: number;
  elH: number;
  /** Cell rectangle on the preview canvas. */
  x: number;
  y: number;
  w: number;
  h: number;
  zoom: number;
  /**
   * Optional crop override (e.g. auto-framing's subject-centered crop). When
   * provided it replaces the center zoom crop; the aspect-fit destination is
   * unchanged. Falls back to computeZoomCrop when absent.
   */
  crop?: SourceCrop;
  settings: BackgroundSettings;
  asset: BackgroundAsset | null;
  mask: PersonMask | null;
}

/** True when a background asset element can be drawn (decoded enough pixels). */
export function backgroundAssetReady(el: HTMLImageElement | HTMLVideoElement): boolean {
  if (el instanceof HTMLVideoElement) {
    return el.readyState >= 2 && el.videoWidth > 0;
  }
  return el.complete && el.naturalWidth > 0;
}

// One reused offscreen canvas for the person layer (resized as needed) —
// avoids per-frame allocation in the 30fps render loop.
let personLayer: HTMLCanvasElement | null = null;

function getPersonLayer(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (!personLayer) personLayer = document.createElement("canvas");
  if (personLayer.width !== w || personLayer.height !== h) {
    personLayer.width = w;
    personLayer.height = h;
  }
  return personLayer;
}

/**
 * Draw one source cell with background replacement applied.
 *
 * Returns true when the cell was drawn WITH the effect, and false when the
 * caller should fall back to the plain (zoom) draw — mode off, image/video
 * mode without a loaded asset, or no person detected yet (pass-through).
 */
export function composeSourceWithBackground(opts: ComposeOptions): boolean {
  const { ctx, el, elW, elH, x, y, w, h, zoom, settings, asset, mask } = opts;

  const assetReady = asset !== null && asset.ready;
  const mode = resolveEffectiveMode(settings, assetReady);
  if (mode === "none") return false;
  if (!mask || shouldPassThrough(mask.coverage)) return false;

  const crop = opts.crop ?? computeZoomCrop(elW, elH, zoom);
  const fit = computeFitRect(elW, elH, x, y, w, h);
  const sx = Math.round(crop.sx);
  const sy = Math.round(crop.sy);
  const sw = Math.round(crop.sw);
  const sh = Math.round(crop.sh);
  const dx = Math.round(fit.dx);
  const dy = Math.round(fit.dy);
  const dw = Math.round(fit.dw);
  const dh = Math.round(fit.dh);
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return false;

  // 1. Backdrop layer.
  if (mode === "blur") {
    ctx.save();
    ctx.filter = `blur(${settings.blurPx}px)`;
    ctx.drawImage(el, sx, sy, sw, sh, dx, dy, dw, dh);
    ctx.restore();
  } else if (mode === "image" || mode === "video") {
    if (!asset) return false;
    const aw =
      asset.el instanceof HTMLVideoElement ? asset.el.videoWidth : asset.el.naturalWidth;
    const ah =
      asset.el instanceof HTMLVideoElement ? asset.el.videoHeight : asset.el.naturalHeight;
    if (aw <= 0 || ah <= 0) return false;
    const fit = coverFit(aw, ah, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.drawImage(asset.el, Math.round(x + fit.dx), Math.round(y + fit.dy), Math.round(fit.dw), Math.round(fit.dh));
    ctx.restore();
  } else {
    // black | white
    ctx.fillStyle = mode === "black" ? "#000000" : "#ffffff";
    ctx.fillRect(x, y, w, h);
  }

  // 2. Person layer: the source cropped exactly like the plain draw, masked to
  //    the segmented person, composited on top of the backdrop.
  const layer = getPersonLayer(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  if (!layer) return false;
  const lctx = layer.getContext("2d");
  if (!lctx) return false;
  lctx.clearRect(0, 0, layer.width, layer.height);

  const px = dx - Math.round(x);
  const py = dy - Math.round(y);
  lctx.drawImage(el, sx, sy, sw, sh, px, py, dw, dh);

  // Map the crop region back into mask pixel space (the mask covers the full
  // source frame), then keep only person pixels.
  const m = cropMaskSourceRect(elW, elH, sx, sy, sw, sh, mask.width, mask.height);
  if (m.dw <= 0 || m.dh <= 0) return false;
  lctx.globalCompositeOperation = "destination-in";
  lctx.drawImage(mask.canvas, m.dx, m.dy, m.dw, m.dh, px, py, dw, dh);
  lctx.globalCompositeOperation = "source-over";

  ctx.drawImage(layer, Math.round(x), Math.round(y));
  return true;
}