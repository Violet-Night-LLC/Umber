export interface SettingsPanelProps {
  outputResolution: string;
  onResolutionChange: (value: string) => void;
  autoReconnect: boolean;
  onAutoReconnectChange: (checked: boolean) => void;
  micEnabled: boolean;
  onMicEnabledChange: (checked: boolean) => void;
  isCapturing: boolean;
  onStopCapture: () => void;
  onClose: () => void;
  saveFolder: string | null;
  onChooseFolder: () => void;
  onResetFolder: () => void;
}

export function SettingsPanel({
  outputResolution,
  onResolutionChange,
  autoReconnect,
  onAutoReconnectChange,
  micEnabled,
  onMicEnabledChange,
  isCapturing,
  onStopCapture,
  onClose,
  saveFolder,
  onChooseFolder,
  onResetFolder,
}: SettingsPanelProps) {
  return (
    <section className="panel settings-panel">
      <div className="panel-header">
        <span className="panel-title">Settings</span>
        <button
          type="button"
          className="settings-close-btn"
          onClick={onClose}
          aria-label="Close settings"
          title="Close (Esc)"
        >
          ✕
        </button>
      </div>
      <div className="panel-body">
        <div className="settings-section">
          <div className="setting-row">
            <label>Output Resolution</label>
            <select value={outputResolution} onChange={(e) => onResolutionChange(e.target.value)}>
              <option value="1920x1080">1920×1080 (Full HD)</option>
              <option value="1280x720">1280×720 (HD)</option>
              <option value="640x480">640×480 (VGA)</option>
              <option value="3840x2160">3840×2160 (4K)</option>
            </select>
          </div>
          <div className="setting-row">
            <label>Save location</label>
            <div className="save-location">
              <span
                className="save-location-path"
                title={saveFolder ?? "Browser Downloads (default)"}
              >
                {saveFolder ?? "Downloads (default)"}
              </span>
              <button type="button" className="small-btn" onClick={onChooseFolder}>
                Choose…
              </button>
              {saveFolder !== null && (
                <button
                  type="button"
                  className="small-btn"
                  onClick={onResetFolder}
                  aria-label="Reset save folder to Downloads"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
          <div className="setting-row">
            <label>Auto-reconnect</label>
            <input
              type="checkbox"
              className="setting-switch"
              checked={autoReconnect}
              onChange={(e) => onAutoReconnectChange(e.target.checked)}
              aria-label="Auto-reconnect on disconnect"
            />
          </div>
          <div className="setting-row">
            <label>Microphone</label>
            <input
              type="checkbox"
              className="setting-switch"
              checked={micEnabled}
              onChange={(e) => onMicEnabledChange(e.target.checked)}
              aria-label="Include microphone audio in recordings"
              title="Record audio from the default microphone"
            />
          </div>
        </div>
      </div>
      <div className="panel-footer">
        <button
          type="button"
          className="action-btn stop"
          onClick={onStopCapture}
          disabled={!isCapturing}
          aria-label="Stop capture"
        >
          Stop Capture
        </button>
      </div>
    </section>
  );
}