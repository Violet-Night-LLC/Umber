/**
 * Browser-only recording glue: MediaRecorder lifecycle over a canvas stream,
 * chunk collection, blob assembly and the save-to-download flow.
 *
 * The pure logic (mime choice, state transitions) lives in mime.ts and state.ts;
 * this file is the DOM boundary, mirroring MiroTalk LK's features/recording layout.
 */

import { chooseRecordingMimeType } from "./mime.ts";
import { stillFileName } from "./still.ts";

export interface BrowserRecorderHandlers {
  /** Called once when recording stops, with the assembled WebM blob. */
  onStop: (blob: Blob) => void;
  /** Called when the MediaRecorder reports an error. */
  onError: () => void;
}

export interface BrowserRecorder {
  /** The capture stream being recorded (exposed for cleanup on unmount). */
  readonly stream: MediaStream;
  /** True while the recorder is running. */
  readonly active: boolean;
  start(timesliceMs?: number): void;
  stop(): void;
}

/**
 * Create a MediaRecorder over `stream` that collects chunks and assembles
 * them into a single WebM blob on stop. Throws when no WebM mime is supported
 * or the stream carries no video track.
 */
export function createBrowserRecorder(
  stream: MediaStream,
  handlers: BrowserRecorderHandlers
): BrowserRecorder {
  if (stream.getVideoTracks().length === 0) {
    throw new Error("Could not capture the preview.");
  }
  const mimeType = chooseRecordingMimeType((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) {
    throw new Error("This WebView does not support WebM recording.");
  }

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, { mimeType });

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onstop = () => {
    stream.getTracks().forEach((track) => track.stop());
    handlers.onStop(new Blob(chunks, { type: "video/webm" }));
  };
  recorder.onerror = () => {
    stream.getTracks().forEach((track) => track.stop());
    handlers.onError();
  };

  return {
    stream,
    get active() {
      return recorder.state !== "inactive";
    },
    start(timesliceMs = 1000) {
      recorder.start(timesliceMs);
    },
    stop() {
      if (recorder.state !== "inactive") recorder.stop();
    },
  };
}

/** Save a blob through the browser download flow (Downloads folder). */
function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Save a recorded blob through the browser download flow (Downloads folder). */
export function downloadWebm(blob: Blob): void {
  downloadBlob(
    blob,
    `gopro-webcam-recording-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`
  );
}

/** Save a captured still (PNG) through the browser download flow. */
export function downloadStill(blob: Blob): void {
  downloadBlob(blob, stillFileName(new Date()));
}