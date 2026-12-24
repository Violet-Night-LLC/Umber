/**
 * Pure recording state machine — no DOM, no timers.
 *
 * Extracted from App.tsx following the MiroTalk LK pattern of keeping
 * feature logic pure and testable (features/recording/{choice,recovery,media}.ts)
 * with browser glue kept separate (browser-recording.ts).
 */

export type RecordingPhase = "idle" | "countdown" | "recording" | "paused" | "stopped";

export interface RecordingState {
  state: RecordingPhase;
  duration: number;
  filePath: string | null;
  error: string | null;
}

/** The countdown starts at this value and counts down to 1 before recording begins. */
export const COUNTDOWN_FROM = 3;

export function initialRecordingState(): RecordingState {
  return { state: "idle", duration: 0, filePath: null, error: null };
}

/**
 * Advance the countdown one second.
 * Returns the next displayed value, or null when the countdown is complete.
 */
export function nextCountdownValue(current: number): number | null {
  const next = current - 1;
  return next > 0 ? next : null;
}

/** Enter the countdown phase, keeping any existing duration/error context. */
export function beginCountdown(prev: RecordingState): RecordingState {
  return { ...prev, state: "countdown" };
}

/** Start recording with a fully fresh state. */
export function beginRecording(): RecordingState {
  return { state: "recording", duration: 0, filePath: null, error: null };
}

/** Flag the recording as stopped (saving happens asynchronously via onstop). */
export function markStopped(prev: RecordingState): RecordingState {
  return { ...prev, state: "stopped" };
}

/** Mark idle with an error message, keeping the elapsed duration. */
export function failRecording(prev: RecordingState, message: string): RecordingState {
  return { ...prev, state: "idle", error: message };
}

/** Annotate the current state with an error without changing the phase. */
export function withError(prev: RecordingState, message: string): RecordingState {
  return { ...prev, error: message };
}

/** Reset back to idle. Optionally attach an error and always clear duration/path. */
export function resetRecording(prev: RecordingState, error: string | null = null): RecordingState {
  return { ...prev, state: "idle", duration: 0, filePath: null, error };
}