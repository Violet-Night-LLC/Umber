/**
 * Public API of the recording feature — the only module outside this folder
 * should import from. Follows the MiroTalk LK features/<name>/index.ts pattern.
 */

export { formatDuration } from "./format.ts";

export type { RecordingPhase, RecordingState } from "./state.ts";
export {
  COUNTDOWN_FROM,
  beginCountdown,
  beginRecording,
  failRecording,
  initialRecordingState,
  markStopped,
  nextCountdownValue,
  resetRecording,
  withError,
} from "./state.ts";

export { WEBM_MIME_CANDIDATES, chooseRecordingMimeType } from "./mime.ts";

export { recordingFileName, stillFileName } from "./file-names.ts";

export type { BrowserRecorder, BrowserRecorderHandlers } from "./browser-recording.ts";
export { createBrowserRecorder, downloadStill, downloadWebm } from "./browser-recording.ts";