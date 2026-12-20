import { useCallback } from "react";

export type SourceType = "screen" | "gopro" | "generic" | "wifi" | "bluetooth" | "screen-fallback";

export interface SourceState {
  id: SourceType;
  name: string;
  enabled: boolean;
  active: boolean;
  connected: boolean;
  position: "primary" | "secondary" | "inactive";
}

export interface SourcePanelProps {
  sources: SourceState[];
  onToggle: (sourceId: SourceType) => Promise<void>;
  onPositionChange: (sourceId: SourceType, position: "primary" | "secondary" | "inactive") => void;
}

export function SourcePanel({
  sources,
  onToggle,
  onPositionChange,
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
            return (
              <div
                key={source.id}
                className={`source-row ${source.enabled ? "active" : ""} ${source.connected ? "" : "disabled"}${source.id === "gopro" && !source.connected ? " error" : ""}`}
              >
                <button
                  type="button"
                  className="source-toggle"
                  role="switch"
                  aria-checked={source.enabled}
                  onClick={() => handleToggle(source.id)}
                  disabled={disabled}
                  title={
                    disabled
                      ? "Not yet implemented"
                      : source.enabled
                      ? `Disable ${source.name}`
                      : `Enable ${source.name}`
                  }
                />
                <span className={`source-badge ${source.connected ? "online" : "error"}`} />
                <div className="source-label">
                  <div className="source-name">{source.name}</div>
                  {source.enabled && (
                    <div className="source-sub">
                      {source.id === "screen" ? "getDisplayMedia" :
                       source.id === "gopro" ? "UVC / GoPro" :
                       source.id === "generic" ? "Webcam" :
                       source.id === "wifi" ? "Network" :
                       source.id === "bluetooth" ? "Bluetooth LE" :
                       "Screen fallback"}
                    </div>
                  )}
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
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}