import { useState, useEffect } from "react";
import type { RefObject } from "react";

export interface PreviewPanelProps {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  isCapturing: boolean;
  hasFrame: boolean;
  recording: boolean;
  maximized: boolean;
  onMaximizeToggle: () => void;
  onDoubleClick: () => void;
  onDropMedia: (mediaIds: string[]) => void;
}

export function PreviewPanel({
  canvasRef,
  isCapturing,
  hasFrame,
  recording,
  maximized,
  onMaximizeToggle,
  onDoubleClick,
  onDropMedia,
}: PreviewPanelProps) {
  const [isDragOver, setIsDragOver] = useState(false);

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    const payload = event.dataTransfer.getData("application/studigo-media");
    if (!payload) return;

    try {
      const media = JSON.parse(payload) as Array<{ id?: unknown }>;
      const ids = media.flatMap((item) =>
        typeof item.id === "string" ? [item.id] : []
      );
      if (ids.length > 0) onDropMedia(ids);
    } catch {
      // Ignore unsupported files or malformed drag payloads.
    }
  };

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
      <div
        className={`preview-stage${isDragOver ? " drop-target" : ""}`}
        onDoubleClick={onDoubleClick}
        onDragEnter={(event) => {
          if (event.dataTransfer.types.includes("application/studigo-media")) {
            setIsDragOver(true);
          }
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("application/studigo-media")) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setIsDragOver(true);
          }
        }}
        onDragLeave={(event) => {
          const nextTarget = event.relatedTarget;
          if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
            setIsDragOver(false);
          }
        }}
        onDrop={handleDrop}
      >
        <canvas ref={canvasRef} className="preview-canvas" />
        {isDragOver && (
          <div className="preview-drop-hint">Drop media to add it to the preview</div>
        )}
        {!hasFrame && (
          <div className="preview-placeholder">
            <div className="placeholder-icon">🎬</div>
            <p className="placeholder-text">
              {isCapturing ? "Waiting for the first video frame…" : "Enable a source to start preview"}
            </p>
          </div>
        )}
        {hasFrame && !recording && (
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