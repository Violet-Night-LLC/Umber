import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";

/** Mirrors src-tauri::ai_agent::StitchResult (snake_case serde fields). */
interface StitchResult {
  output_path: string;
  duration_secs: number;
  segment_count: number;
  rationale: string;
}

interface AiStitchPanelProps {
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

export function AiStitchPanel({ onNotify }: AiStitchPanelProps) {
  const [clips, setClips] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<StitchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const addClips = useCallback(async () => {
    try {
      const picked = await open({
        multiple: true,
        title: "Select clips to stitch with AI",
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

  const stitch = useCallback(async () => {
    if (clips.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const outPath = await save({
        title: "Save stitched video",
        defaultPath: "studigo-ai-stitch.mp4",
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
        `AI stitch done: ${res.segment_count} segments · ${res.duration_secs.toFixed(1)}s`,
        "success"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotify(`AI stitch failed: ${msg}`, "error");
    } finally {
      setBusy(false);
    }
  }, [clips, busy, onNotify]);

  return (
    <section className="panel ai-stitch-panel">
      <div className="panel-header">
        <h2 className="panel-title">AI Stitch</h2>
        {busy && <span className="ai-stitch-busy">directing…</span>}
      </div>
      <div className="panel-body">
        {clips.length === 0 ? (
          <p className="ai-stitch-hint">
            Add clips, then the local AI director picks the best moments, orders them, and
            renders one video. Runs fully offline (Ollama + FFmpeg).
          </p>
        ) : (
          <ul className="ai-stitch-list">
            {clips.map((clip) => (
              <li key={clip} className="ai-stitch-item" title={clip}>
                <span className="ai-stitch-name">{baseName(clip)}</span>
                <button
                  type="button"
                  className="ai-stitch-remove"
                  onClick={() => setClips((prev) => prev.filter((c) => c !== clip))}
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