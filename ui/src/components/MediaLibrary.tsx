import { useCallback, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

export type MediaKind = "image" | "video";

export interface MediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  enabled: boolean;
  active: boolean;
  path: string;
}

export interface ClipAudioState {
  volume: number;
  muted: boolean;
  blocked: boolean;
}

export interface MediaLibraryProps {
  mediaItems: MediaItem[];
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
  onImport: () => Promise<void>;
  clipAudio?: Record<string, ClipAudioState>;
  onClipVolume?: (id: string, volume: number) => void;
  onClipMuteToggle?: (id: string) => void;
}

function ClipAudioControls({
  item,
  audio,
  onVolume,
  onMuteToggle,
}: {
  item: MediaItem;
  audio?: ClipAudioState;
  onVolume: (id: string, volume: number) => void;
  onMuteToggle: (id: string) => void;
}) {
  const muted = audio?.muted ?? false;
  const blocked = audio?.blocked ?? false;
  return (
    <div className="media-audio" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`media-mute ${muted || blocked ? "off" : "on"}`}
        onClick={() => onMuteToggle(item.id)}
        title={
          blocked
            ? "Sound blocked by autoplay policy — click to enable"
            : muted
              ? "Unmute"
              : "Mute"
        }
        aria-label={muted || blocked ? "Unmute clip" : "Mute clip"}
      >
        {muted || blocked ? "🔇" : "🔊"}
      </button>
      <input
        className="media-volume"
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={muted ? 0 : (audio?.volume ?? 1)}
        onChange={(e) => onVolume(item.id, Number(e.target.value))}
        aria-label={`Volume for ${item.name}`}
      />
      {blocked && <span className="media-audio-hint">tap 🔊 for sound</span>}
    </div>
  );
}

export function MediaLibrary({
  mediaItems,
  onToggle,
  onRemove,
  onImport,
  clipAudio,
  onClipVolume,
  onClipMuteToggle,
}: MediaLibraryProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  }, []);

  const filtered = mediaItems.filter(
    (m) => !searchQuery || m.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleImport = useCallback(async () => {
    await onImport();
  }, [onImport]);

  if (mediaItems.length === 0) {
    return (
      <section className="panel media-panel">
        <div className="panel-header">
          <span className="panel-title">Media Library</span>
          <span className="media-count">0 items</span>
        </div>
        <div className="panel-body">
          <div className="media-header">
            <input
              ref={searchRef}
              className="media-search"
              placeholder="Search assets…"
              value={searchQuery}
              onChange={handleSearchChange}
              autoFocus
            />
            <button className="media-import" onClick={handleImport}>
              <span>＋</span> Import Media
            </button>
          </div>
          <div className="media-empty">
            <div className="empty-icon">📁</div>
            <p>No media imported yet.</p>
            <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: 6 }}>
              Import local images/videos to composite with live sources.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="panel media-panel">
      <div className="panel-header">
        <span className="panel-title">Media Library</span>
        <span className="media-count">{mediaItems.length} items</span>
      </div>
      <div className="panel-body">
        <div className="media-header">
          <input
            ref={searchRef}
            className="media-search"
            placeholder="Search assets…"
            value={searchQuery}
            onChange={handleSearchChange}
          />
          <button className="media-import" onClick={handleImport}>
            <span>＋</span> Import Media
          </button>
        </div>

        <div className="media-grid">
          {filtered.map((item) => (
            <div
              key={item.id}
              className={`media-card ${item.enabled ? "selected" : ""} draggable`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("application/studigo-media", JSON.stringify([item]));
                e.dataTransfer.effectAllowed = "move";
              }}
              onClick={() => onToggle(item.id)}
              title={item.name}
            >
              <div className="media-kind-badge">
                {item.kind === "image" ? "🖼️" : "🎞️"}
              </div>
              {item.kind === "image" ? (
                <img
                  className="media-thumb"
                  src={convertFileSrc(item.path)}
                  alt={item.name}
                  width={120}
                  height={68}
                />
              ) : (
                <div className="media-video-placeholder" aria-hidden="true">
                  ▶
                </div>
              )}
              <div className="media-name">{item.name}</div>
              {item.kind === "video" && onClipVolume && onClipMuteToggle && (
                <ClipAudioControls
                  item={item}
                  audio={clipAudio?.[item.id]}
                  onVolume={onClipVolume}
                  onMuteToggle={onClipMuteToggle}
                />
              )}
              <button
                type="button"
                className={`media-toggle ${item.enabled ? "enabled" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle(item.id);
                }}
                aria-label={item.enabled ? "Disable" : "Enable"}
                title={item.enabled ? "Disable media" : "Enable media"}
              />
              <button
                type="button"
                className="media-remove"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(item.id);
                }}
                title="Remove"
                aria-label="Remove"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}