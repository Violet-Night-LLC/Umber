/**
 * Custom save folder for recordings and stills.
 *
 * With no folder configured, captures fall back to the browser download
 * flow (the OS Downloads folder). The chosen folder is persisted in
 * localStorage; storage failures never throw — the setting just stays in
 * memory for the session.
 */

/** localStorage key holding the custom media save folder. */
export const SAVE_FOLDER_KEY = "studi-...lder";

/** Minimal storage surface (window.localStorage conforms). */
export interface SaveFolderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Trim a folder value; blank/empty means "use the default Downloads". */
export function normalizeSaveFolder(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** How a captured file should be saved given the custom folder setting. */
export type SavePlan = { mode: "download" } | { mode: "invoke"; folder: string };

/** Route a capture: invoke the native save command, or browser download. */
export function planMediaSave(folder: string | null | undefined): SavePlan {
  const normalized = normalizeSaveFolder(folder);
  return normalized === null ? { mode: "download" } : { mode: "invoke", folder: normalized };
}

/** Load the saved folder (null = browser Downloads default). Never throws. */
export function loadSaveFolder(storage: SaveFolderStorage): string | null {
  try {
    return normalizeSaveFolder(storage.getItem(SAVE_FOLDER_KEY));
  } catch {
    return null;
  }
}

/** Persist (or clear, when null) the custom folder. Never throws. */
export function saveSaveFolder(storage: SaveFolderStorage, folder: string | null): void {
  try {
    const normalized = normalizeSaveFolder(folder);
    if (normalized === null) storage.removeItem(SAVE_FOLDER_KEY);
    else storage.setItem(SAVE_FOLDER_KEY, normalized);
  } catch {
    // storage unavailable — the setting stays in memory only
  }
}
