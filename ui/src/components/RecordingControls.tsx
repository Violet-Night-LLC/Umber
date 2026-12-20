export interface RecordingControlsProps {
  state: "idle" | "countdown" | "recording" | "paused" | "stopped";
  duration: number;
  isCapturing: boolean;
  onRecord: () => void;
  onStop: () => void;
  countdownValue: number | null;
  error: string | null;
}

export function RecordingControls({
  state,
  duration,
  isCapturing,
  onRecord,
  onStop,
  countdownValue,
  error,
}: RecordingControlsProps) {
  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  const idleHint =
    state === "idle" && !isCapturing
      ? "Enable a camera source first"
      : state === "idle"
      ? "Ready to record"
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
              disabled={!isCapturing}
              aria-label={!isCapturing ? "Enable a source first" : "Start recording"}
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
              aria-label="Record again"
            >
              <span className="record-icon">🔴</span>
              Record Again
            </button>
          )}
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