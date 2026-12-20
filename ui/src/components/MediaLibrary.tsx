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

export interface MediaLibraryProps {
  mediaItems: MediaItem[];
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
  onImport: () => Promise<void>;
  onDrop: (items: MediaItem[], x: number, y: number) => void;
  isCapturing: boolean;
}

export function MediaLibrary({
  mediaItems,
  onToggle,
  onRemove,
  onImport,
  onDrop,
  isCapturing,
}: MediaLibraryProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  }, []);

  const filtered = mediaItems.filter(
    (m) => !searchQuery || m.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const itemsJson = e.dataTransfer.getData("application/studigo-media");
      if (!itemsJson) return;
      try {
        const dropped = JSON.parse(itemsJson) as MediaItem[];
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        onDrop(dropped, x, y);
      } catch {
        // ignore malformed drop payload
      }
    },
    [onDrop]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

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
            <button className="media-import" onClick={handleImport} disabled={!isCapturing}>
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
          <button className="media-import" onClick={handleImport} disabled={!isCapturing}>
            <span>＋</span> Import Media
          </button>
        </div>

        <div
          className="media-grid"
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={(e) => e.preventDefault()}
        >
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
              <img
                className="media-thumb"
                src={convertFileSrc(item.path)}
                alt={item.name}
                width={120}
                height={68}
              />
              <div className="media-name">{item.name}</div>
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