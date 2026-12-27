import { useEffect, useState } from "react";

import { type FramingSettings } from "../features/framing/index.ts";
import {
  onFaceDetectorStatusChange,
  type FaceDetectorStatus,
} from "../features/framing/detector.ts";

interface FramingPanelProps {
  settings: FramingSettings;
  onChange: (settings: FramingSettings) => void;
}

const STATUS_LABEL: Record<FaceDetectorStatus, string> = {
  idle: "○ idle",
  loading: "◌ loading…",
  ready: "● ready",
  unavailable: "✕ unavailable",
};

export function FramingPanel({ settings, onChange }: FramingPanelProps) {
  const [detectorStatus, setDetectorStatus] = useState<FaceDetectorStatus>("idle");
  useEffect(() => onFaceDetectorStatusChange(setDetectorStatus), []);

  return (
    <section className="panel framing-panel">
      <div className="panel-header">
        <h2 className="panel-title">Auto-Frame</h2>
        <span
          className={`bg-seg-status ${detectorStatus}`}
          title="Face detection model (runs locally)"
        >
          {STATUS_LABEL[detectorStatus]}
        </span>
      </div>
      <div className="panel-body">
        <button
          type="button"
          className={`bg-mode-btn framing-toggle ${settings.enabled ? "active" : ""}`}
          aria-pressed={settings.enabled}
          onClick={() => onChange({ ...settings, enabled: !settings.enabled })}
        >
          {settings.enabled ? "● Auto-Frame On" : "○ Auto-Frame Off"}
        </button>
        <p className="bg-note">
          Keeps your face centered with natural headroom as you move, using
          on-device face detection — nothing leaves your machine. Works on
          GoPro and Generic Camera. Use the zoom slider for tighter or looser
          framing.
        </p>
        {detectorStatus === "unavailable" && (
          <p className="bg-note error">
            Face detection model failed to load. Re-run <code>npm install</code>{" "}
            in the ui folder to restore the bundled MediaPipe assets.
          </p>
        )}
      </div>
    </section>
  );
}