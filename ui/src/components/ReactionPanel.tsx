export interface ReactionPanelProps {
  /** At least one imported clip is enabled in the scene. */
  active: boolean;
  /** True when clips currently lead (take the first/left slot). */
  mediaFirst: boolean;
  /** Swap which side the clip takes. */
  onToggleSides: () => void;
  /** Restart every enabled clip from the beginning. */
  onRestartClips: () => void;
}

/**
 * Reaction controls: put an imported clip beside the camera and comment on it
 * live. The clip is composited into the layout by the main render loop; this
 * panel only chooses the side order and restarts playback so the commentary
 * lines up with the clip.
 */
export function ReactionPanel({
  active,
  mediaFirst,
  onToggleSides,
  onRestartClips,
}: ReactionPanelProps) {
  return (
    <section className="panel reaction-panel">
      <div className="panel-header">
        <span className="panel-title">Reaction</span>
      </div>
      <div className="panel-body">
        {!active ? (
          <p className="recording-hint">
            Enable a clip in the library to react to it beside your camera.
          </p>
        ) : (
          <>
            <button
              type="button"
              className="still-btn"
              onClick={onToggleSides}
              aria-label="Swap which side the clip appears on"
            >
              <span className="still-icon" aria-hidden="true">⇄</span>
              Swap sides · clip {mediaFirst ? "left" : "right"}
            </button>
            <button
              type="button"
              className="still-btn"
              onClick={onRestartClips}
              aria-label="Restart the enabled clip from the beginning"
            >
              <span className="still-icon" aria-hidden="true">⏮</span>
              Restart clip
            </button>
            <p className="recording-hint">
              Press Record — enabled clips restart automatically so your
              commentary lines up.
            </p>
          </>
        )}
      </div>
    </section>
  );
}