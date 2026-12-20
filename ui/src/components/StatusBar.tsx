export type ConnectionState = "Connected" | "Disconnected" | "Reconnecting";
export type HealthState = "Healthy" | "Degraded" | "Disconnected" | "Uninitialized";

export interface StatusBarProps {
  connectionState: ConnectionState;
  fps: number;
  resolution: string;
  health: HealthState;
}

export function StatusBar({
  connectionState,
  fps,
  resolution,
  health,
}: StatusBarProps) {
  const stateOk = connectionState === "Connected";
  const healthOk = health === "Healthy";

  const stateClasses = [
    "status-chip",
    stateOk ? "success" : "error",
  ].filter(Boolean).join(" ");

  const healthClasses = [
    "status-chip",
    healthOk ? "success" : "error",
  ].filter(Boolean).join(" ");

  const stateDotClasses = [
    "status-dot",
    stateOk ? "online" : "error",
  ].filter(Boolean).join(" ");

  const healthDotClasses = [
    "status-dot",
    healthOk ? "online" : "error",
  ].filter(Boolean).join(" ");

  const stateValueClasses = [
    "status-value",
    stateOk ? "ok" : "error",
  ].filter(Boolean).join(" ");

  const healthValueClasses = [
    "status-value",
    healthOk ? "ok" : "error",
  ].filter(Boolean).join(" ");

  return (
    <div className="status-bar">
      <div className={stateClasses} title={`Capture state: ${connectionState}`}>
        <span className={stateDotClasses} aria-hidden="true" />
        <span className="status-label">State</span>
        <span className={stateValueClasses}>{connectionState}</span>
      </div>
      <div className="status-chip" title="Frames per second">
        <span className="status-dot online" aria-hidden="true" />
        <span className="status-label">FPS</span>
        <span className="status-value">{fps}</span>
      </div>
      <div className="status-chip" title="Output resolution">
        <span className="status-dot online" aria-hidden="true" />
        <span className="status-label">Resolution</span>
        <span className="status-value">{resolution}</span>
      </div>
      <div className={healthClasses} title={`Source health: ${health}`}>
        <span className={healthDotClasses} aria-hidden="true" />
        <span className="status-label">Health</span>
        <span className={healthValueClasses}>{health}</span>
      </div>
    </div>
  );
}