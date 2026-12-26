import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import {
  BACKGROUND_MODE_LABELS,
  clampBlurPx,
  type BackgroundMode,
  type BackgroundSettings,
} from "../features/background/index.ts";
import {
  onSegmenterStatusChange,
  type SegmenterStatus,
} from "../features/background/segmenter.ts";

interface BackgroundPanelProps {
  settings: BackgroundSettings;
  onChange: (settings: BackgroundSettings) => void;
  assetPath: string | null;
  onAssetChange: (path: string | null) => void;
  assetError?: string | null;
}

const MODES: BackgroundMode[] = ["none", "blur", "image", "video", "black", "white"];

const STATUS_LABEL: Record<SegmenterStatus, string> = {
  idle: "○ idle",
  loading: "◌ loading…",
  ready: "● ready",
  unavailable: "✕ unavailable",
};

export function BackgroundPanel({
  settings,
  onChange,
  assetPath,
  onAssetChange,
  assetError,
}: BackgroundPanelProps) {
  const [segStatus, setSegStatus] = useState<SegmenterStatus>("idle");
  useEffect(() => onSegmenterStatusChange(setSegStatus), []);

  const setMode = (mode: BackgroundMode) => onChange({ ...settings, mode });
  const needsAsset = settings.mode === "image" || settings.mode === "video";

  const pickAsset = async () => {
    const isVideo = settings.mode === "video";
    try {
      const picked = await open({
        title: isVideo ? "Choose background video" : "Choose background image",
        filters: isVideo
          ? [{ name: "Videos", extensions: ["mp4", "mov", "webm", "mkv", "avi", "m4v"] }]
          : [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }],
      });
      if (picked) onAssetChange(String(Array.isArray(picked) ? picked[0] : picked));
    } catch (err) {
      console.error("[background] asset picker failed", err);
    }
  };

  const assetName = assetPath ? assetPath.split(/[\\/]/).pop() : null;

  return (
    <section className="panel background-panel">
      <div className="panel-header">
        <h2 className="panel-title">Background</h2>
        <span className={`bg-seg-status ${segStatus}`} title="Person segmentation model (local)">
          {STATUS_LABEL[segStatus]}
        </span>
      </div>
      <div className="panel-body">
        <div className="bg-mode-grid" role="radiogroup" aria-label="Background mode">
          {MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={settings.mode === mode}
              className={`bg-mode-btn ${settings.mode === mode ? "active" : ""}`}
              onClick={() => setMode(mode)}
            >
              {BACKGROUND_MODE_LABELS[mode]}
            </button>
          ))}
        </div>

        {settings.mode === "blur" && (
          <div className="source-zoom">
            <span className="source-zoom-label">Strength</span>
            <input
              className="source-zoom-slider"
              type="range"
              min={2}
              max={40}
              step={1}
              value={settings.blurPx}
              onChange={(e) =>
                onChange({ ...settings, blurPx: clampBlurPx(Number(e.target.value)) })
              }
              aria-label="Blur strength"
            />
            <span className="source-zoom-value">{settings.blurPx}px</span>
          </div>
        )}

        {needsAsset && (
          <div className="bg-asset-row">
            <button type="button" className="bg-asset-btn" onClick={pickAsset}>
              {assetName
                ? "Replace…"
                : settings.mode === "video"
                  ? "Choose video…"
                  : "Choose image…"}
            </button>
            {assetName && (
              <>
                <span className="bg-asset-name" title={assetPath ?? undefined}>
                  {assetName}
                </span>
                <button
                  type="button"
                  className="bg-asset-clear"
                  onClick={() => onAssetChange(null)}
                  aria-label="Clear background asset"
                >
                  ×
                </button>
              </>
            )}
          </div>
        )}

        {assetError && (
          <p className="bg-note error" role="alert">
            ✕ {assetError}
          </p>
        )}

        <p className="bg-note">
          Applies to GoPro and Generic Camera. Recording captures the preview, so the
          effect is included in saved videos.
        </p>
        {segStatus === "unavailable" && (
          <p className="bg-note error">
            Segmentation model failed to load. Re-run <code>npm install</code> in the ui
            folder to restore the bundled MediaPipe assets.
          </p>
        )}
      </div>
    </section>
  );
}