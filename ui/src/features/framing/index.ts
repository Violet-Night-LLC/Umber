// Auto-framing: keep the subject centered (with natural headroom) as they move.
//
// Pure crop math lives in framing.ts (unit-tested); the MediaPipe FaceDetector
// wrapper lives in detector.ts. This module is the stable surface the UI and
// the render loop import.

export {
  computeSubjectCrop,
  lerpCrop,
  DEFAULT_VERTICAL_BIAS,
  type FaceBox,
  type SubjectCropOptions,
} from "./framing.ts";

export {
  getFaceDetector,
  getCachedFaceDetector,
  getFaceDetectorStatus,
  onFaceDetectorStatusChange,
  pickPrimaryFace,
  type FaceDetectorStatus,
} from "./detector.ts";

/**
 * Minimum zoom auto-framing applies, so there is always crop room to follow the
 * subject. At zoom = 1 the crop is the full frame and physically can't move, so
 * framing engages a gentle minimum magnification when enabled.
 */
export const MIN_FRAME_ZOOM = 1.2;

/** Per-rendered-frame smoothing factor for auto-framing motion (0-1). */
export const FRAME_SMOOTH_FACTOR = 0.2;

export interface FramingSettings {
  /** Master toggle. When false, the plain center crop is used. */
  enabled: boolean;
}

export const DEFAULT_FRAMING_SETTINGS: FramingSettings = {
  enabled: false,
};

/**
 * Whether a source can be auto-framed: live camera sources with a person in
 * frame (GoPro / Generic Camera). Screen capture, Wi-Fi and Bluetooth cards are
 * excluded — there's no subject to track.
 */
export function framingAppliesTo(sourceId: string): boolean {
  return sourceId === "gopro" || sourceId === "generic";
}