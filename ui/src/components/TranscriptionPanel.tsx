/**
 * Transcription panel — turns a recording into a full transcript + an .srt
 * subtitle file using the local faster-whisper sidecar. Fully offline; the
 * .srt is written next to the source media.
 */
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { loadSaveFolder } from "../features/storage";

/** Mirrors src-tauri::transcription::TranscribeResult (snake_case serde). */
interface TranscribeResult {
  text: string;
  language: string;
  duration_secs: number;
  srt_path: string;
  segment_count: number;
}

/** Mirrors src-tauri::RecentClip (snake_case serde fields). */
interface RecentClip {
  path: string;
  name: string;
  size_bytes: number;
  modified_unix_secs: number;
}

interface TranscriptionPanelProps {
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

function formatSize(bytes: number): string {
  if (bytes >= 1000000) return `${(bytes / 1000000).toFixed(1)} MB`;
  if (bytes >= 1000) return `${Math.round(bytes / 1000)} KB`;
  return `${bytes} B`;
}

function formatAge(unixSecs: number): string {
  const elapsed = Math.max(0, Math.floor(Date.now() / 1000) - unixSecs);
  const hours = Math.floor(elapsed / 3600);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ago`;
  if (hours >= 1) return `${hours}h ago`;
  const mins = Math.floor(elapsed / 60);
  if (mins >= 1) return `${mins}m ago`;
  return "just now";
}

/** Derive the .srt path that sits next to the media file. */
function srtPathFor(mediaPath: string): string {
  const dot = mediaPath.lastIndexOf(".");
  const sep = Math.max(mediaPath.lastIndexOf("/"), mediaPath.lastIndexOf("\\"));
  return dot > sep ? `${mediaPath.slice(0, dot)}.srt` : `${mediaPath}.srt`;
}

export function TranscriptionPanel({ onNotify }: TranscriptionPanelProps) {
  const [recent, setRecent] = useState<RecentClip[]>([]);
  const [recentFolder, setRecentFolder] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<TranscribeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Auto-detect recent media from the configured save folder (same source as
  // AI Highlights). Degrades silently.
  const scanRecent = useCallback(async () => {
    const folder = loadSaveFolder(window.localStorage);
    setRecentFolder(folder);
    if (!folder) {
      setRecent([]);
      return;
    }
    setScanning(true);
    try {
      const found = await invoke<RecentClip[]>("list_recent_clips", { folder });
      setRecent(found);
    } catch {
      setRecent([]);
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    scanRecent();
  }, [scanRecent]);

  const addFile = useCallback(async () => {
    try {
      const picked = await open({
        title: "Select media to transcribe",
        filters: [
          {
            name: "Media",
            extensions: ["webm", "mp4", "mov", "mkv", "mp3", "wav", "m4a", "aac"],
          },
        ],
      });
      if (!picked) return;
      setSelected(picked);
      setResult(null);
      setError(null);
    } catch (err) {
      onNotify(
        `Could not open the file picker: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
    }
  }, [onNotify]);

  const selectClip = useCallback((clip: RecentClip) => {
    setSelected(clip.path);
    setResult(null);
    setError(null);
  }, []);

  const transcribe = useCallback(async () => {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await invoke<TranscribeResult>("transcribe_media", {
        media_path: selected,
        out_srt: srtPathFor(selected),
        model: "base",
      });
      setResult(res);
      onNotify(
        `Transcribed ${res.segment_count} segments · ${res.duration_secs.toFixed(1)}s (${res.language})`,
        "success"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotify(`Transcription failed: ${msg}`, "error");
    } finally {
      setBusy(false);
    }
  }, [selected, busy, onNotify]);

  return (
    <section className="panel transcription-panel">
      <div className="panel-header">
        <h2 className="panel-title">Transcribe &amp; Captions</h2>
        {busy && <span className="ai-stitch-busy">transcribing…</span>}
      </div>
      <div className="panel-body">
        {recentFolder && (
          <div className="ai-hl-recent">
            <div className="ai-hl-recent-head">
              <span>Recent media</span>
              <button
                type="button"
                className="ai-hl-rescan"
                onClick={scanRecent}
                disabled={scanning}
                title="Rescan save folder"
                aria-label="Rescan save folder"
              >
                {scanning ? "…" : "↻"}
              </button>
            </div>
            {recent.length > 0 ? (
              <ul className="ai-stitch-list">
                {recent.map((clip) => (
                  <li
                    key={clip.path}
                    className={`ai-stitch-item${
                      selected === clip.path ? " transcription-selected" : ""
                    }`}
                    title={clip.path}
                  >
                    <span className="ai-stitch-name">{clip.name}</span>
                    <span className="ai-hl-recent-meta">
                      {formatSize(clip.size_bytes)} · {formatAge(clip.modified_unix_secs)}
                    </span>
                    <button
                      type="button"
                      className="ai-hl-add"
                      onClick={() => selectClip(clip)}
                      aria-label={`Transcribe ${clip.name}`}
                      title="Select for transcription"
                    >
                      🎤
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ai-stitch-hint">No media in the last 7 days.</p>
            )}
          </div>
        )}

        {selected ? (
          <p className="ai-stitch-hint">
            Selected: <strong>{baseName(selected)}</strong>
          </p>
        ) : (
          <p className="ai-stitch-hint">
            Pick a recording (or add a file) and transcribe it locally — you get a full
            transcript plus an .srt subtitle file saved next to the media. Runs offline
            (faster-whisper).
          </p>
        )}

        <div className="ai-stitch-actions">
          <button type="button" className="bg-asset-btn" onClick={addFile} disabled={busy}>
            Add file…
          </button>
          <button
            type="button"
            className="ai-stitch-run"
            onClick={transcribe}
            disabled={busy || !selected}
          >
            {busy ? "Transcribing…" : "Transcribe"}
          </button>
        </div>

        {error && <p className="bg-note error">{error}</p>}

        {result && (
          <div className="ai-stitch-result">
            <p className="ai-stitch-result-line">
              {result.segment_count} segments · {result.duration_secs.toFixed(1)}s ·{" "}
              {result.language}
            </p>
            <p className="transcription-text">{result.text}</p>
            <div className="transcription-srt-actions">
              <button
                type="button"
                className="bg-asset-btn"
                onClick={() =>
                  openPath(result.srt_path).catch(() =>
                    onNotify("Could not open the .srt file.", "error")
                  )
                }
              >
                Open .srt
              </button>
              <span className="ai-hl-recent-meta" title={result.srt_path}>
                {baseName(result.srt_path)}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}