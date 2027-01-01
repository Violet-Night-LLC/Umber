export type AudioSourceMode = "off" | "microphone" | "system" | "both";

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
}

export interface SettingsPanelProps {
  outputResolution: string;
  onResolutionChange: (value: string) => void;
  autoReconnect: boolean;
  onAutoReconnectChange: (checked: boolean) => void;
  audioSource: AudioSourceMode;
  onAudioSourceChange: (mode: AudioSourceMode) => void;
  audioDevices: AudioDeviceOption[];
  audioDeviceId: string;
  onAudioDeviceChange: (deviceId: string) => void;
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
  audioSource,
  onAudioSourceChange,
  audioDevices,
  audioDeviceId,
  onAudioDeviceChange,
  isCapturing,
  onStopCapture,
  onClose,
  saveFolder,
  onChooseFolder,
  onResetFolder,
}: SettingsPanelProps) {
  const showMicPicker = audioSource === "microphone" || audioSource === "both";
  const usesSystemAudio = audioSource === "system" || audioSource === "both";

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
            <label>Audio source</label>
            <select
              value={audioSource}
              onChange={(e) => onAudioSourceChange(e.target.value as AudioSourceMode)}
              aria-label="Audio source for recordings"
              title="Choose what recordings capture audio from"
            >
              <option value="microphone">Microphone</option>
              <option value="system">System audio</option>
              <option value="both">Microphone + system audio</option>
              <option value="off">No audio</option>
            </select>
          </div>
          {showMicPicker && (
            <div className="setting-row">
              <label>Microphone</label>
              <select
                value={audioDeviceId}
                onChange={(e) => onAudioDeviceChange(e.target.value)}
                aria-label="Microphone input device"
                title="Choose which microphone to record"
              >
                <option value="">System default</option>
                {audioDevices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {usesSystemAudio && (
            <p className="recording-hint">
              System audio is captured through the screen-share picker. Choose a surface and turn on
              the audio-sharing option. If audio can't be shared here, recordings fall back to the
              microphone or video only.
            </p>
          )}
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