/** WebM mime candidates in preference order (vp9 first, plain webm last). */
export const WEBM_MIME_CANDIDATES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
] as const;

/**
 * Pick the first supported WebM mime type.
 * `isSupported` is injectable so the choice logic stays testable without a DOM.
 */
export function chooseRecordingMimeType(isSupported: (type: string) => boolean): string | null {
  for (const type of WEBM_MIME_CANDIDATES) {
    if (isSupported(type)) return type;
  }
  return null;
}