/**
 * AI Highlights panel — auto-detects recent clips from the configured save
 * folder and renders one highlight reel with a local AI director (Ollama +
 * FFmpeg). Fully offline; the AI also writes a shareable title + description.
 */
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { loadSaveFolder } from "../features/storage";

/** Mirrors src-tauri::ai_agent::StitchResult (snake_case serde fields). */
interface StitchResult {
  output_path: string;
  duration_secs: number;
  segment_count: number;
  rationale: string;
  title: string;
  description: string;
}

/** Mirrors src-tauri::RecentClip (snake_case serde fields). */
interface RecentClip {
  path: string;
  name: string;
  size_bytes: number;
  modified_unix_secs: number;
}

interface AiHighlightsPanelProps {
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

export function AiHighlightsPanel({ onNotify }: AiHighlightsPanelProps) {
  const [clips, setClips] = useState<string[]>([]);
  const [recent, setRecent] = useState<RecentClip[]>([]);
  const [recentFolder, setRecentFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<StitchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Auto-detect recent clips from the configured save folder. Degrades
  // silently — detection never blocks manual clip picking.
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

  const addClips = useCallback(async () => {
    try {
      const picked = await open({
        multiple: true,
        title: "Select clips for AI Highlights",
        filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm", "avi", "m4v"] }],
      });
      if (!picked) return;
      const paths = (Array.isArray(picked) ? picked : [picked]).map(String);
      setClips((prev) => {
        const next = [...prev];
        for (const p of paths) if (!next.includes(p)) next.push(p);
        return next;
      });
      setResult(null);
      setError(null);
    } catch (err) {
      onNotify(
        `Could not open the file picker: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
    }
  }, [onNotify]);

  const addRecent = useCallback((clip: RecentClip) => {
    setClips((prev) => (prev.includes(clip.path) ? prev : [...prev, clip.path]));
    setResult(null);
    setError(null);
  }, []);

  const removeClip = useCallback((path: string) => {
    setClips((prev) => prev.filter((c) => c !== path));
  }, []);

  const stitch = useCallback(async () => {
    if (clips.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const outPath = await save({
        title: "Save highlight reel",
        defaultPath: "kinera-highlights.mp4",
        filters: [{ name: "MP4 video", extensions: ["mp4"] }],
      });
      if (!outPath) {
        setBusy(false);
        return; // user cancelled the save dialog — don't run the agent
      }
      const res = await invoke<StitchResult>("ai_stitch", {
        files: clips,
        out_path: outPath,
        max_clips: 8,
      });
      setResult(res);
      onNotify(
        `Highlight reel ready: ${res.segment_count} segments · ${res.duration_secs.toFixed(1)}s`,
        "success"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotify(`AI Highlights failed: ${msg}`, "error");
    } finally {
      setBusy(false);
    }
  }, [clips, busy, onNotify]);

  return (
    <section className="panel ai-stitch-panel">
      <div className="panel-header">
        <h2 className="panel-title">AI Highlights</h2>
        {busy && <span className="ai-stitch-busy">directing…</span>}
      </div>
      <div className="panel-body">
        {recentFolder && (
          <div className="ai-hl-recent">
            <div className="ai-hl-recent-head">
              <span>Recent clips</span>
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
                  <li key={clip.path} className="ai-stitch-item" title={clip.path}>
                    <span className="ai-stitch-name">{clip.name}</span>
                    <span className="ai-hl-recent-meta">
                      {formatSize(clip.size_bytes)} · {formatAge(clip.modified_unix_secs)}
                    </span>
                    <button
                      type="button"
                      className="ai-hl-add"
                      onClick={() => addRecent(clip)}
                      disabled={clips.includes(clip.path)}
                      aria-label={`Add ${clip.name} to the reel`}
                    >
                      {clips.includes(clip.path) ? "added" : "+"}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ai-stitch-hint">No clips in the last 7 days.</p>
            )}
          </div>
        )}

        {clips.length === 0 ? (
          <p className="ai-stitch-hint">
            Add clips, then the local AI director picks the best moments, orders them, and
            renders one highlight reel with a shareable title. Runs fully offline (Ollama +
            FFmpeg).
          </p>
        ) : (
          <ul className="ai-stitch-list">
            {clips.map((clip) => (
              <li key={clip} className="ai-stitch-item" title={clip}>
                <span className="ai-stitch-name">{baseName(clip)}</span>
                <button
                  type="button"
                  className="ai-stitch-remove"
                  onClick={() => removeClip(clip)}
                  aria-label={`Remove ${baseName(clip)}`}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="ai-stitch-actions">
          <button type="button" className="bg-asset-btn" onClick={addClips} disabled={busy}>
            Add clips…
          </button>
          <button
            type="button"
            className="ai-stitch-run"
            onClick={stitch}
            disabled={busy || clips.length === 0}
          >
            {busy ? "Rendering…" : "Render with AI"}
          </button>
        </div>

        {error && <p className="bg-note error">{error}</p>}

        {result && (
          <div className="ai-stitch-result">
            {result.title && <h3 className="ai-hl-title">{result.title}</h3>}
            {result.description && <p className="ai-hl-desc">{result.description}</p>}
            <p className="ai-stitch-result-line">
              {result.segment_count} segments · {result.duration_secs.toFixed(1)}s →{" "}
              {baseName(result.output_path)}
            </p>
            {result.rationale && (
              <p className="ai-stitch-rationale">“{result.rationale}”</p>
            )}
            <button
              type="button"
              className="bg-asset-btn"
              onClick={() =>
                openPath(result.output_path).catch(() =>
                  onNotify("Could not open the output file.", "error")
                )
              }
            >
              Open file
            </button>
          </div>
        )}
      </div>
    </section>
  );
}