// Local MediaPipe face detection for auto-framing.
//
// FaceDetector (BlazeFace short-range) runs on the SAME bundled MediaPipe wasm
// as the person segmenter and needs no network — only the model file, which
// lives in ui/public/mediapipe/models/. Kept lazy + GPU-then-CPU (mirroring
// segmenter.ts) so the app degrades gracefully when no accelerator is present,
// and so auto-framing simply no-ops instead of crashing when the model is
// unavailable.

import {
  FaceDetector,
  FilesetResolver,
  type FaceDetectorResult,
} from "@mediapipe/tasks-vision";

import type { FaceBox } from "./framing.ts";

const WASM_DIR = "/mediapipe/wasm";
const MODEL_PATH = "/mediapipe/models/blaze_face_short_range.tflite";

/** Minimum detection confidence (0-1) for a face to count for framing. */
const MIN_DETECTION_CONFIDENCE = 0.5;

export type FaceDetectorStatus = "idle" | "loading" | "ready" | "unavailable";

type StatusListener = (status: FaceDetectorStatus) => void;

let detectorPromise: Promise<FaceDetector | null> | null = null;
let detector: FaceDetector | null = null;
let status: FaceDetectorStatus = "idle";
const listeners = new Set<StatusListener>();

function setStatus(next: FaceDetectorStatus): void {
  if (next === status) return;
  status = next;
  for (const listener of listeners) listener(status);
}

/** Subscribe to face-detector status changes. Returns an unsubscribe fn. */
export function onFaceDetectorStatusChange(listener: StatusListener): () => void {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

export function getFaceDetectorStatus(): FaceDetectorStatus {
  return status;
}

/** Synchronously return the detector once loaded, else null. */
export function getCachedFaceDetector(): FaceDetector | null {
  return detector;
}

async function createDetector(): Promise<FaceDetector | null> {
  try {
    setStatus("loading");
    const wasmFileset = await FilesetResolver.forVisionTasks(WASM_DIR);
    try {
      detector = await FaceDetector.createFromOptions(wasmFileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: "GPU" },
        runningMode: "VIDEO",
        minDetectionConfidence: MIN_DETECTION_CONFIDENCE,
      });
    } catch (gpuErr) {
      console.warn("[framing] GPU delegate failed, falling back to CPU", gpuErr);
      detector = await FaceDetector.createFromOptions(wasmFileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: "CPU" },
        runningMode: "VIDEO",
        minDetectionConfidence: MIN_DETECTION_CONFIDENCE,
      });
    }
    setStatus("ready");
    return detector;
  } catch (err) {
    console.error("[framing] face detector init failed", err);
    detector = null;
    setStatus("unavailable");
    return null;
  }
}

/**
 * Lazily initialize the shared FaceDetector (GPU, falling back to CPU).
 * Resolves null when the model can't load; auto-framing then no-ops.
 */
export function getFaceDetector(): Promise<FaceDetector | null> {
  if (detector) return Promise.resolve(detector);
  if (!detectorPromise) {
    detectorPromise = createDetector().catch((err) => {
      console.error("[framing] face detector load failed", err);
      detectorPromise = null;
      return null;
    });
  }
  return detectorPromise;
}

/**
 * Pick the most prominent face from a detection result, as a source-pixel
 * FaceBox. "Most prominent" = largest bounding-box area (the subject closest
 * to the camera), which is the person framing should track. Returns null when
 * nothing was detected.
 *
 * boundingBox coordinates are in the input frame's pixel space, matching the
 * videoWidth/videoHeight passed to computeSubjectCrop.
 */
export function pickPrimaryFace(
  result: FaceDetectorResult | null,
): FaceBox | null {
  if (!result || !result.detections || result.detections.length === 0) return null;
  let best: FaceBox | null = null;
  let bestArea = 0;
  for (const detection of result.detections) {
    const box = detection.boundingBox;
    if (!box) continue;
    const area = box.width * box.height;
    if (area > bestArea) {
      bestArea = area;
      best = {
        cx: box.originX + box.width / 2,
        cy: box.originY + box.height / 2,
        w: box.width,
        h: box.height,
      };
    }
  }
  return best;
}