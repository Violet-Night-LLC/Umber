import { useCallback } from "react";

export type SourceType = "screen" | "gopro" | "generic" | "wifi" | "bluetooth" | "screen-fallback";

export interface SourceState {
  id: SourceType;
  name: string;
  enabled: boolean;
  active: boolean;
  connected: boolean;
  connecting?: boolean;
  error?: string;
  position: "primary" | "secondary" | "inactive";
  /** Per-source zoom (1 = full frame, >1 = centered crop). Tames wide-angle/fisheye edges. */
  zoom?: number;
}

export interface SourcePanelProps {
  sources: SourceState[];
  onToggle: (sourceId: SourceType) => Promise<void>;
  onPositionChange: (sourceId: SourceType, position: "primary" | "secondary" | "inactive") => void;
  onZoomChange: (sourceId: SourceType, zoom: number) => void;
}

export function SourcePanel({
  sources,
  onToggle,
  onPositionChange,
  onZoomChange,
}: SourcePanelProps) {
  const handleToggle = useCallback(
    async (sourceId: SourceType) => {
      await onToggle(sourceId);
    },
    [onToggle]
  );

  const handlePositionChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>, sourceId: SourceType) => {
      onPositionChange(sourceId, (e.target.value as "primary" | "secondary" | "inactive") ?? "inactive");
    },
    [onPositionChange]
  );

  return (
    <section className="panel source-panel">
      <div className="panel-header">
        <span className="panel-title">Sources</span>
      </div>
      <div className="panel-body">
        <div className="source-list">
          {sources.map((source) => {
            const disabled = source.id === "wifi" || source.id === "bluetooth";
            const rowState = source.error
              ? "error"
              : source.connecting
              ? "connecting"
              : source.connected
              ? "active"
              : "";
            return (
              <div
                key={source.id}
                className={`source-row ${source.enabled ? "active" : ""} ${rowState}`}
                title={source.error}
              >
                <button
                  type="button"
                  className="source-toggle"
                  role="switch"
                  aria-checked={source.enabled}
                  onClick={() => handleToggle(source.id)}
                  disabled={disabled || source.connecting}
                  aria-label={source.enabled ? `Disable ${source.name}` : `Enable ${source.name}`}
                  aria-busy={source.connecting ?? false}
                  title={
                    disabled
                      ? "Not yet implemented"
                      : source.enabled
                      ? `Disable ${source.name}`
                      : `Enable ${source.name}`
                  }
                />
                <span
                  className={`source-badge ${source.connected ? "online" : source.connecting ? "connecting" : source.error ? "error" : ""}`}
                  title={source.error ?? (source.connected ? "Connected" : source.connecting ? "Connecting" : "Ready")}
                />
                <div className="source-label">
                  <div className="source-name">{source.name}</div>
                  <div className="source-sub">
                    {source.error ??
                      (source.connecting
                        ? "Connecting…"
                        : source.connected
                        ? source.id === "screen"
                          ? "Screen share"
                          : source.id === "gopro"
                          ? "GoPro camera"
                          : source.id === "generic"
                          ? "USB webcam"
                          : source.id === "wifi"
                          ? "Network"
                          : source.id === "bluetooth"
                          ? "Bluetooth LE"
                          : "Screen fallback"
                        : disabled
                        ? "Not available yet"
                        : "Ready to connect")}
                  </div>
                </div>
                {source.enabled && (
                  <select
                    className="position-chip"
                    value={source.position}
                    onChange={(e) => handlePositionChange(e, source.id)}
                    title="Composite position"
                  >
                    <option value="primary">Primary</option>
                    <option value="secondary">PiP / Secondary</option>
                    <option value="inactive">Inactive</option>
                  </select>
                )}
                {source.connected && (
                  <span className="connection-dot" title="Connected" aria-hidden="true" />
                )}
                {source.enabled && (
                  <div className="source-zoom">
                    <label className="source-zoom-label" htmlFor={`source-zoom-${source.id}`}>
                      Zoom
                    </label>
                    <input
                      id={`source-zoom-${source.id}`}
                      className="source-zoom-slider"
                      type="range"
                      min="1"
                      max="2.5"
                      step="0.05"
                      value={source.zoom ?? 1}
                      onChange={(e) => onZoomChange(source.id, Number(e.target.value))}
                      aria-label={`${source.name} zoom level`}
                      title="Crop the wide-angle edges to reduce the fisheye look"
                    />
                    <span className="source-zoom-value">{(source.zoom ?? 1).toFixed(2)}&times;</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}