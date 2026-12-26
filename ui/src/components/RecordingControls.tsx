import { formatDuration } from "../features/recording/index.ts";
import type { RecordingPhase } from "../features/recording/index.ts";

export interface RecordingControlsProps {
  state: RecordingPhase;
  duration: number;
  canRecord: boolean;
  onRecord: () => void;
  onStop: () => void;
  onCaptureStill: () => void;
  countdownValue: number | null;
  error: string | null;
}

export function RecordingControls({
  state,
  duration,
  canRecord,
  onRecord,
  onStop,
  onCaptureStill,
  countdownValue,
  error,
}: RecordingControlsProps) {
  const idleHint =
    state === "idle" && !canRecord
      ? "Connect a source and wait for the preview"
      : state === "idle"
      ? "Ready · saves to Downloads"
      : null;

  return (
    <section className="panel recording-panel">
      <div className="panel-header">
        <span className="panel-title">Recording</span>
        <span className={`recording-state-chip ${state}`}>{state}</span>
      </div>
      <div className="panel-body">
        <div className="recording-stack">
          {state === "idle" && (
            <button
              type="button"
              className="record-btn-large record"
              onClick={onRecord}
              disabled={!canRecord}
              aria-label={!canRecord ? "Wait for a live preview" : "Start recording"}
            >
              <span className="record-icon">🔴</span>
              Record
            </button>
          )}
          {(state === "recording" || state === "paused") && (
            <button
              type="button"
              className="record-btn-large stop"
              onClick={onStop}
              aria-label="Stop recording"
            >
              <span className="stop-icon">⏹️</span>
              Stop ({formatDuration(duration)})
            </button>
          )}
          {state === "countdown" && (
            <button
              type="button"
              className="record-btn-large countdown"
              disabled
              aria-label="Recording starting"
            >
              <span className="countdown-icon">⏳</span>
              Starting in {countdownValue}s…
            </button>
          )}
          {state === "stopped" && (
            <button
              type="button"
              className="record-btn-large record"
              onClick={onRecord}
              disabled={!canRecord}
              aria-label="Record again"
            >
              <span className="record-icon">🔴</span>
              Record Again
            </button>
          )}
          <button
            type="button"
            className="still-btn"
            onClick={onCaptureStill}
            disabled={!canRecord}
            aria-label={!canRecord ? "Wait for a live preview" : "Capture still image"}
          >
            <span className="still-icon" aria-hidden="true">📸</span>
            Capture still
          </button>
        </div>

        <div className={["recording-duration", state === "recording" ? "recording" : ""].filter(Boolean).join(" ")}>
          <span className="duration-label">{state}</span>
          <span>{formatDuration(duration)}</span>
        </div>

        {error && <p className="recording-error">{error}</p>}
        {!error && idleHint && (
          <p className="recording-hint">{idleHint}</p>
        )}
      </div>
    </section>
  );
}