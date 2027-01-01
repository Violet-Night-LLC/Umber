/**
 * Compare panel — render two clips together with the local FFmpeg:
 * split-screen (side by side) or sequential (back to back). Pick a left and a
 * right clip, choose the layout and whether to keep audio, then create.
 */
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { loadSaveFolder } from "../features/storage";

/** Mirrors src-tauri::RecentClip. */
interface RecentClip {
  path: string;
  name: string;
  size_bytes: number;
  modified_unix_secs: number;
}

/** Mirrors src-tauri::compare::CompareResult. */
interface CompareResult {
  output_path: string;
  width: number;
  height: number;
  duration_secs: number;
}

type Mode = "split" | "sequential";
type AudioChoice = "keep" | "silent";

interface ComparePanelProps {
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

export function ComparePanel({ onNotify }: ComparePanelProps) {
  const [recent, setRecent] = useState<RecentClip[]>([]);
  const [left, setLeft] = useState<string | null>(null);
  const [right, setRight] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("split");
  const [audio, setAudio] = useState<AudioChoice>("keep");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CompareResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scanRecent = useCallback(async () => {
    const folder = loadSaveFolder(window.localStorage);
    if (!folder) {
      setRecent([]);
      return;
    }
    try {
      setRecent(await invoke<RecentClip[]>("list_recent_clips", { folder }));
    } catch {
      setRecent([]);
    }
  }, []);

  useEffect(() => {
    scanRecent();
  }, [scanRecent]);

  const pickFor = useCallback(
    async (slot: "left" | "right") => {
      try {
        const picked = await open({
          title: `Choose the ${slot} clip`,
          filters: [{ name: "Video", extensions: ["webm", "mp4", "mov", "mkv", "m4v", "avi"] }],
        });
        if (!picked) return;
        if (slot === "left") setLeft(picked);
        else setRight(picked);
        setResult(null);
        setError(null);
      } catch (err) {
        onNotify(
          `Could not open the file picker: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      }
    },
    [onNotify]
  );

  const create = useCallback(async () => {
    if (!left || !right || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const folder = loadSaveFolder(window.localStorage);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const base = `kinera-compare-${stamp}.mp4`;
      const outPath = folder ? `${folder.replace(/[\\/]+$/, "")}/${base}` : base;
      const res = await invoke<CompareResult>("compare_clips", {
        left_path: left,
        right_path: right,
        out_path: outPath,
        mode,
        audio,
      });
      setResult(res);
      onNotify(
        `Comparison created (${res.width}×${res.height}, ${res.duration_secs.toFixed(1)}s)`,
        "success"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotify(`Comparison failed: ${msg}`, "error");
    } finally {
      setBusy(false);
    }
  }, [left, right, busy, mode, audio, onNotify]);

  return (
    <section className="panel compare-panel">
      <div className="panel-header">
        <h2 className="panel-title">Compare Clips</h2>
        {busy && <span className="ai-stitch-busy">rendering…</span>}
      </div>
      <div className="panel-body">
        <div className="compare-slots">
          <div className="compare-slot">
            <span className="compare-slot-label">Left</span>
            <span className="compare-slot-name" title={left ?? undefined}>
              {left ? baseName(left) : "None"}
            </span>
            <button
              type="button"
              className="bg-asset-btn"
              onClick={() => pickFor("left")}
              disabled={busy}
            >
              Choose…
            </button>
          </div>
          <div className="compare-slot">
            <span className="compare-slot-label">Right</span>
            <span className="compare-slot-name" title={right ?? undefined}>
              {right ? baseName(right) : "None"}
            </span>
            <button
              type="button"
              className="bg-asset-btn"
              onClick={() => pickFor("right")}
              disabled={busy}
            >
              Choose…
            </button>
          </div>
        </div>

        {recent.length > 0 && (
          <div className="ai-hl-recent">
            <div className="ai-hl-recent-head">
              <span>Recent media</span>
              <button
                type="button"
                className="ai-hl-rescan"
                onClick={scanRecent}
                title="Rescan save folder"
                aria-label="Rescan save folder"
              >
                ↻
              </button>
            </div>
            <ul className="ai-stitch-list">
              {recent.map((clip) => (
                <li
                  key={clip.path}
                  className={`ai-stitch-item${
                    left === clip.path || right === clip.path ? " compare-selected" : ""
                  }`}
                  title={clip.path}
                >
                  <span className="ai-stitch-name">{clip.name}</span>
                  <button
                    type="button"
                    className="compare-pick"
                    onClick={() => {
                      setLeft(clip.path);
                      setResult(null);
                    }}
                    aria-label={`Set ${clip.name} as the left clip`}
                    disabled={busy}
                  >
                    L
                  </button>
                  <button
                    type="button"
                    className="compare-pick"
                    onClick={() => {
                      setRight(clip.path);
                      setResult(null);
                    }}
                    aria-label={`Set ${clip.name} as the right clip`}
                    disabled={busy}
                  >
                    R
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="compare-options">
          <div className="compare-option-row">
            <span className="compare-option-label">Layout</span>
            <div className="compare-segment">
              <button
                type="button"
                className={mode === "split" ? "compare-seg-btn compare-seg-active" : "compare-seg-btn"}
                onClick={() => setMode("split")}
                disabled={busy}
              >
                Split-screen
              </button>
              <button
                type="button"
                className={
                  mode === "sequential" ? "compare-seg-btn compare-seg-active" : "compare-seg-btn"
                }
                onClick={() => setMode("sequential")}
                disabled={busy}
              >
                Sequential
              </button>
            </div>
          </div>
          <div className="compare-option-row">
            <span className="compare-option-label">Audio</span>
            <div className="compare-segment">
              <button
                type="button"
                className={
                  audio === "keep" ? "compare-seg-btn compare-seg-active" : "compare-seg-btn"
                }
                onClick={() => setAudio("keep")}
                disabled={busy}
              >
                {mode === "split" ? "Left clip" : "Each clip"}
              </button>
              <button
                type="button"
                className={
                  audio === "silent" ? "compare-seg-btn compare-seg-active" : "compare-seg-btn"
                }
                onClick={() => setAudio("silent")}
                disabled={busy}
              >
                No audio
              </button>
            </div>
          </div>
        </div>

        <div className="ai-stitch-actions">
          <button
            type="button"
            className="ai-stitch-run"
            onClick={create}
            disabled={busy || !left || !right}
          >
            {busy ? "Rendering…" : "Create comparison"}
          </button>
        </div>

        {error && <p className="bg-note error">{error}</p>}

        {result && (
          <div className="ai-stitch-result">
            <p className="ai-stitch-result-line">
              {result.width}×{result.height} · {result.duration_secs.toFixed(1)}s ·{" "}
              {mode === "split" ? "split-screen" : "sequential"}
            </p>
            <div className="transcription-srt-actions">
              <button
                type="button"
                className="bg-asset-btn"
                onClick={() =>
                  openPath(result.output_path).catch(() =>
                    onNotify("Could not open the file.", "error")
                  )
                }
              >
                Open result
              </button>
              <span className="ai-hl-recent-meta" title={result.output_path}>
                {baseName(result.output_path)}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}