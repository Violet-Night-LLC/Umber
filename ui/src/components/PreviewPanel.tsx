import { useRef, useEffect } from "react";

export interface PreviewPanelProps {
  isCapturing: boolean;
  recording: boolean;
  maximized: boolean;
  onMaximizeToggle: () => void;
  onDoubleClick: () => void;
}

export function PreviewPanel({
  isCapturing,
  recording,
  maximized,
  onMaximizeToggle,
  onDoubleClick,
}: PreviewPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && maximized) {
        onMaximizeToggle();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [maximized, onMaximizeToggle]);

  return (
    <section
      className={`panel preview-panel ${maximized ? "maximized" : ""}`}
      onDoubleClick={onDoubleClick}
    >
      {!maximized && (
        <div className="panel-header">
          <span className="panel-title">Preview</span>
          <button
            type="button"
            className="btn-maximize"
            onClick={onMaximizeToggle}
            title={maximized ? "Restore (Esc)" : "Maximize (F11)"}
            aria-label={maximized ? "Restore preview" : "Maximize preview"}
          >
            {maximized ? "⛶" : "⛯"}
          </button>
        </div>
      )}
      <div className="preview-stage" onDoubleClick={onDoubleClick}>
        <canvas ref={canvasRef} className="preview-canvas" />
        {!isCapturing && (
          <div className="preview-placeholder">
            <div className="placeholder-icon">🎬</div>
            <p className="placeholder-text">Enable a source to start preview</p>
          </div>
        )}
        {isCapturing && !recording && (
          <div className="preview-hud">
            <div className="live-badge">
              <span className="live-dot" aria-hidden="true" />
              LIVE
            </div>
          </div>
        )}
        {maximized && (
          <button
            type="button"
            className="btn-restore"
            onClick={(e) => {
              e.stopPropagation();
              onMaximizeToggle();
            }}
            title="Restore preview (Esc)"
          >
            ✕ Restore
          </button>
        )}
      </div>
      {maximized && (
        <div className="panel-footer">
          <span className="maximized-hint">Double-click or press Esc to restore</span>
        </div>
      )}
    </section>
  );
}