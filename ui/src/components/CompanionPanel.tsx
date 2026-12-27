/**
 * AI Companion — a general conversational partner that can also *see* the
 * camera feed. On-demand vision: with the 📷 toggle on, every message you send
 * carries a snapshot of the preview, so the local model sees what you see.
 *
 * Fully offline (Ollama). Turns are serialized (send is disabled while a reply
 * is pending) — the natural throttle the feature calls for.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";

interface ChatMessage {
  role: "user" | "companion";
  text: string;
}

interface CompanionPanelProps {
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
  /** Grabs the current preview frame as base64 JPEG; null when not ready. */
  captureFrame: () => string | null;
}

export function CompanionPanel({ onNotify, captureFrame }: CompanionPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [shareCamera, setShareCamera] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const send = useCallback(async () => {
    const message = input.trim();
    if (!message || busy) return;
    setBusy(true);
    setInput("");
    setMessages((prev) => [...prev, { role: "user", text: message }]);
    try {
      // On-demand vision: attach a fresh preview frame when the camera is on.
      const image = shareCamera ? captureFrame() : null;
      const reply = await invoke<string>("ai_companion", {
        message,
        image_base64: image,
      });
      setMessages((prev) => [...prev, { role: "companion", text: reply }]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [...prev, { role: "companion", text: `⚠️ ${msg}` }]);
      onNotify(`Companion failed: ${msg}`, "error");
    } finally {
      setBusy(false);
    }
  }, [input, busy, shareCamera, captureFrame, onNotify]);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void send();
      }
    },
    [send]
  );

  return (
    <section className="panel companion-panel">
      <div className="panel-header">
        <h2 className="panel-title">AI Companion</h2>
        <label className="companion-cam-toggle" title="Attach a camera snapshot to each message">
          <input
            type="checkbox"
            checked={shareCamera}
            onChange={(e) => setShareCamera(e.target.checked)}
          />
          <span>📷 sees camera</span>
        </label>
      </div>
      <div className="panel-body">
        <div className="companion-chat" ref={scrollRef}>
          {messages.length === 0 && !busy ? (
            <p className="companion-empty">
              Talk it through — a partner, a confidant, an expert.
              {shareCamera ? " It can see your camera while you chat." : ""} Runs
              entirely offline.
            </p>
          ) : (
            messages.map((m, i) => (
              <div key={i} className={`companion-msg companion-msg-${m.role}`}>
                <span className="companion-msg-author">
                  {m.role === "user" ? "You" : "Companion"}
                </span>
                <p className="companion-msg-text">{m.text}</p>
              </div>
            ))
          )}
          {busy && (
            <div className="companion-msg companion-msg-companion">
              <span className="companion-msg-author">Companion</span>
              <p className="companion-msg-text companion-typing">thinking…</p>
            </div>
          )}
        </div>
        <div className="companion-input-row">
          <textarea
            className="companion-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Say something…"
            rows={2}
            disabled={busy}
            aria-label="Message the AI companion"
          />
          <button
            type="button"
            className="companion-send"
            onClick={() => void send()}
            disabled={busy || input.trim().length === 0}
          >
            Send
          </button>
        </div>
      </div>
    </section>
  );
}