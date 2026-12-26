/**
 * Pure filename helpers for captured media files.
 * The DOM side (blob download) lives in browser-recording.ts.
 */

/**
 * Build the download filename for a still captured at `now`.
 *
 * The ISO timestamp has colons and dots replaced, which are illegal on
 * Windows file systems — the same convention the recording WebM names use.
 */
export function stillFileName(now: Date): string {
  const iso = now.toISOString().replace(/[:.]/g, "-");
  return `studi-go-still-${iso}.png`;
}

/**
 * Build the download filename for a recording finished at `now`.
 * Camera-agnostic prefix; colons/dots replaced for Windows.
 */
export function recordingFileName(now: Date): string {
  const iso = now.toISOString().replace(/[:.]/g, "-");
  return `studi-go-recording-${iso}.webm`;
}
