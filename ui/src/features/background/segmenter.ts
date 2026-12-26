// Person segmentation via MediaPipe tasks-vision (bundled locally — no CDN,
// no network at runtime). The wasm loader and model ship under
// ui/public/mediapipe/ so the app works fully offline.
//
// Design notes:
// - Lazy singleton: the ~14 MB wasm + model only load when a background effect
//   is actually active.
// - GPU delegate first, CPU fallback (WebView2 on Windows generally has GPU).
// - Status is observable so the UI can show ready/loading/unavailable.

import { FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";
import type { ImageSegmenterResult } from "@mediapipe/tasks-vision";

export type SegmenterStatus = "idle" | "loading" | "ready" | "unavailable";

const WASM_DIR = "/mediapipe/wasm";
const MODEL_PATH = "/mediapipe/models/selfie_segmenter_landscape.tflite";

let status: SegmenterStatus = "idle";
let instance: ImageSegmenter | null = null;
let loading: Promise<ImageSegmenter | null> | null = null;
const listeners = new Set<(s: SegmenterStatus) => void>();

function setStatus(next: SegmenterStatus): void {
  if (status === next) return;
  status = next;
  listeners.forEach((cb) => cb(next));
}

export function getSegmenterStatus(): SegmenterStatus {
  return status;
}

/** Subscribe to status changes; the callback fires immediately with the current status. */
export function onSegmenterStatusChange(cb: (s: SegmenterStatus) => void): () => void {
  listeners.add(cb);
  cb(status);
  return () => {
    listeners.delete(cb);
  };
}

/** Synchronous peek at the segmenter; only non-null once init succeeded. */
export function getCachedSegmenter(): ImageSegmenter | null {
  return instance;
}

async function createSegmenter(): Promise<ImageSegmenter> {
  const vision = await FilesetResolver.forVisionTasks(WASM_DIR);
  const options = (delegate: "GPU" | "CPU") =>
    ({
      baseOptions: { modelAssetPath: MODEL_PATH, delegate },
      runningMode: "VIDEO" as const,
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    }) as const;
  try {
    return await ImageSegmenter.createFromOptions(vision, options("GPU"));
  } catch (gpuErr) {
    console.warn("[background] GPU delegate failed, retrying with CPU", gpuErr);
    return await ImageSegmenter.createFromOptions(vision, options("CPU"));
  }
}

/**
 * Lazily initialize the segmenter. Resolves `null` when the bundled assets are
 * missing or initialization fails (the UI then reports "unavailable"); a later
 * call may retry.
 */
export function getSegmenter(): Promise<ImageSegmenter | null> {
  if (instance) return Promise.resolve(instance);
  if (loading) return loading;
  setStatus("loading");
  loading = createSegmenter()
    .then((segmenter) => {
      instance = segmenter;
      setStatus("ready");
      return segmenter;
    })
    .catch((err) => {
      console.error("[background] segmenter init failed", err);
      setStatus("unavailable");
      loading = null; // allow a retry on next activation
      return null;
    });
  return loading;
}

// ---------------------------------------------------------------------------
// Mask extraction
// ---------------------------------------------------------------------------

export interface PersonMask {
  /** Canvas with the person region opaque (white) and everything else clear. */
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** Fraction of pixels classified as person (0..1). */
  coverage: number;
}

/**
 * Convert a segmentation result into a reusable person mask canvas.
 *
 * Uses confidenceMasks[0] — the foreground (person) confidence in 0..1 — the
 * documented, delegate-stable signal for the selfie segmenter. The category
 * mask is deliberately NOT used: it encodes 0 = person and 255 = background
 * (google-ai-edge/mediapipe#6435), so thresholding it selects the background
 * and swaps every effect onto the face. Returns null when no confidence mask
 * is present (segmenter misconfigured or frame skipped).
 */
export function extractPersonMask(result: ImageSegmenterResult): PersonMask | null {
  const mask = result.confidenceMasks?.[0];
  if (!mask) return null;
  const w = mask.width;
  const h = mask.height;
  if (w <= 0 || h <= 0) return null;
  const data = mask.getAsFloat32Array();
  if (data.length === 0) return null;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const image = ctx.createImageData(w, h);
  let person = 0;
  const n = Math.min(data.length, w * h);
  for (let i = 0; i < n; i++) {
    const isPerson = data[i] > 0.5;
    if (isPerson) person++;
    const v = isPerson ? 255 : 0;
    image.data[i * 4] = v;
    image.data[i * 4 + 1] = v;
    image.data[i * 4 + 2] = v;
    image.data[i * 4 + 3] = v;
  }
  ctx.putImageData(image, 0, 0);
  return { canvas, width: w, height: h, coverage: person / n };
}