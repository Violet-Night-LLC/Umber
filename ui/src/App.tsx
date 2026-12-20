import { useRef, useState, useCallback, useEffect } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

import { SourcePanel, SourceType, SourceState } from "./components/SourcePanel";
import {
  MediaLibrary,
  MediaItem,
  MediaKind,
} from "./components/MediaLibrary";
import { LayoutSelector, SceneLayout } from "./components/LayoutSelector";
import { PreviewPanel, PreviewPanelProps } from "./components/PreviewPanel";
import { RecordingControls, RecordingControlsProps } from "./components/RecordingControls";
import { StatusBar, ConnectionState, HealthState } from "./components/StatusBar";
import { SettingsPanel, SettingsPanelProps } from "./components/SettingsPanel";
import { ToastContainer, Toast } from "./components/ToastContainer";

import "./App.css";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type MediaRecorderState = "idle" | "countdown" | "recording" | "paused" | "stopped";

interface RecordingState {
  state: MediaRecorderState;
  duration: number;
  filePath: string | null;
  error: string | null;
}

interface GoProDetection {
  detected: boolean;
  camera_named: boolean;
  usb_vid_match: boolean;
  camera_index: number | null;
  camera_name: string | null;
  all_cameras: string[];
  message: string;
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

function App() {
  // Refs for the render loop and media elements
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const enabledSourcesRef = useRef<Set<SourceType>>(new Set());
  const sourceVideosRef = useRef<Map<SourceType, HTMLVideoElement>>(new Map());
  const sourceStreamsRef = useRef<Map<SourceType, MediaStream>>(new Map());
  const mediaItemsRef = useRef<MediaItem[]>([]);
  const mediaElsRef = useRef<Map<string, HTMLImageElement | HTMLVideoElement>>(new Map());
  const frameCountRef = useRef(0);
  const lastTimeRef = useRef(performance.now());
  const rafRef = useRef<number | null>(null);
  const recordingTimerRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const toastIdRef = useRef(0);

  // State
  const [sources, setSources] = useState<SourceState[]>([
    { id: "screen", name: "Screen", enabled: false, active: false, connected: false, position: "inactive" },
    { id: "gopro", name: "GoPro", enabled: false, active: false, connected: false, position: "inactive" },
    { id: "generic", name: "Generic Camera", enabled: false, active: false, connected: false, position: "inactive" },
    { id: "wifi", name: "WiFi", enabled: false, active: false, connected: false, position: "inactive" },
    { id: "bluetooth", name: "Bluetooth", enabled: false, active: false, connected: false, position: "inactive" },
  ]);

  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [sceneLayout, setSceneLayout] = useState<SceneLayout>("single");
  const [fps, setFps] = useState<number>(0);
  const [resolution, setResolution] = useState<string>("1920x1080");
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [connectionState, setConnectionState] = useState<ConnectionState>("Disconnected");
  const [sourceHealth, setSourceHealth] = useState<HealthState>("Uninitialized");
  const [autoReconnect, setAutoReconnect] = useState<boolean>(true);
  const [recordingState, setRecordingState] = useState<RecordingState>({
    state: "idle",
    duration: 0,
    filePath: null,
    error: null,
  });
  const [countdownValue, setCountdownValue] = useState<number | null>(null);
  const [isPreviewMaximized, setIsPreviewMaximized] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  const showToast = useCallback((message: string, type: Toast["type"] = "info") => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  const updateFps = useCallback(() => {
    const now = performance.now();
    const delta = now - lastTimeRef.current;
    frameCountRef.current++;
    if (delta >= 1000) {
      setFps(Math.round((frameCountRef.current * 1000) / delta));
      frameCountRef.current = 0;
      lastTimeRef.current = now;
    }
  }, []);

  const getPrimarySource = useCallback((): SourceType | null => {
    const s = sources.find((s) => s.enabled && s.position === "primary");
    return s ? s.id : sources.find((s) => s.enabled)?.id || null;
  }, [sources]);

  const getActiveDrawables = useCallback((): string[] => {
    const fixed = sources
      .filter((s) => s.enabled)
      .sort((a, b) => {
        const rank = { primary: 0, secondary: 1, inactive: 2 };
        return (rank[a.position] ?? 2) - (rank[b.position] ?? 2);
      })
      .map((s) => s.id);
    const media = mediaItems.filter((m) => m.enabled).map((m) => `media:${m.id}`);
    return [...fixed, ...media];
  }, [sources, mediaItems]);

  const drawSource = useCallback(
    (ctx: CanvasRenderingContext2D, sourceId: string, x: number, y: number, w: number, h: number) => {
      let vid: HTMLVideoElement | null = null;
      let img: HTMLImageElement | null = null;
      if (sourceId.startsWith("media:")) {
        const el = mediaElsRef.current.get(sourceId.slice(6));
        if (el instanceof HTMLVideoElement) vid = el;
        else if (el instanceof HTMLImageElement) img = el;
      } else {
        vid = sourceVideosRef.current.get(sourceId as SourceType) ?? null;
      }

      let ready = false;
      let elW = 0;
      let elH = 0;
      if (vid) {
        ready = vid.readyState >= 2 && vid.videoWidth > 0;
        elW = vid.videoWidth;
        elH = vid.videoHeight;
      } else if (img) {
        ready = img.complete && img.naturalWidth > 0;
        elW = img.naturalWidth;
        elH = img.naturalHeight;
      }

      if (!ready || (elW === 0 && elH === 0)) {
        ctx.fillStyle = "#1a1a2e";
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = "#555";
        ctx.font = "12px var(--font-ui)";
        ctx.textAlign = "center";
        ctx.fillText(`${sourceId}: not ready`, x + w / 2, y + h / 2);
        return;
      }
      const srcAspect = elW / Math.max(1, elH);
      const targetAspect = w / Math.max(1, h);
      let drawW = w,
        drawH = h,
        drawX = x,
        drawY = y;
      if (srcAspect > targetAspect) {
        drawH = w / srcAspect;
        drawY = y + (h - drawH) / 2;
      } else {
        drawW = h * srcAspect;
        drawX = x + (w - drawW) / 2;
      }
      const el = vid ?? img!;
      ctx.drawImage(el, Math.round(drawX), Math.round(drawY), Math.round(drawW), Math.round(drawH));
    },
    []
  );

  const renderFrame = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const [width, height] = resolution.split("x").map(Number);
    const drawables = getActiveDrawables();
    const canvasW = isPreviewMaximized ? window.innerWidth : 960;
    const canvasH = isPreviewMaximized ? window.innerHeight : Math.round((960 * height) / width);

    canvas.width = canvasW;
    canvas.height = canvasH;

    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvasW, canvasH);

    if (sceneLayout === "single") {
      const primary = drawables[0] ?? null;
      if (primary) drawSource(ctx, primary, 0, 0, canvasW, canvasH);
    } else if (sceneLayout === "pip") {
      const primary = drawables[0] ?? null;
      const secondary = drawables[1] ?? null;
      if (primary) drawSource(ctx, primary, 0, 0, canvasW, canvasH);
      if (secondary) {
        const pipW = canvasW * 0.3;
        const pipH = (pipW * height) / width;
        const pipX = canvasW - pipW - 16;
        const pipY = canvasH - pipH - 16;
        ctx.fillStyle = "#000";
        ctx.fillRect(pipX - 2, pipY - 2, pipW + 4, pipH + 4);
        drawSource(ctx, secondary, pipX, pipY, pipW, pipH);
        ctx.strokeStyle = "#00ff88";
        ctx.lineWidth = 2;
        ctx.strokeRect(pipX, pipY, pipW, pipH);
      }
    } else if (sceneLayout === "side_by_side") {
      const halfW = canvasW / 2;
      if (drawables[0]) drawSource(ctx, drawables[0], 0, 0, halfW, canvasH);
      if (drawables[1]) drawSource(ctx, drawables[1], halfW, 0, halfW, canvasH);
      ctx.strokeStyle = "#00ff88";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(halfW, 0);
      ctx.lineTo(halfW, canvasH);
      ctx.stroke();
    } else if (sceneLayout === "grid") {
      const halfW = canvasW / 2;
      const halfH = canvasH / 2;
      const slots = [
        [0, 0, halfW, halfH],
        [halfW, 0, halfW, halfH],
        [0, halfH, halfW, halfH],
        [halfW, halfH, halfW, halfH],
      ];
      slots.forEach(([sx, sy, sw, sh], idx) => {
        if (drawables[idx]) drawSource(ctx, drawables[idx], sx, sy, sw, sh);
        else {
          ctx.fillStyle = "#111119";
          ctx.fillRect(sx + 1, sy + 1, sw - 2, sh - 2);
        }
      });
    }

    updateFps();
    rafRef.current = requestAnimationFrame(renderFrame);
  }, [
    sources,
    sceneLayout,
    resolution,
    isPreviewMaximized,
    drawSource,
    getActiveDrawables,
    updateFps,
  ]);

  // ---------------------------------------------------------------------------
  // Source management
  // ---------------------------------------------------------------------------

  const enableSource = async (sourceId: SourceType) => {
    try {
      if (sourceId === "screen") {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
          audio: false,
        });
        sourceStreamsRef.current.set("screen", stream);

        const vid = document.createElement("video");
        vid.srcObject = stream;
        vid.autoplay = true;
        vid.playsInline = true;
        vid.style.display = "none";
        document.body.appendChild(vid);
        sourceVideosRef.current.set("screen", vid);

        setSources((prev) =>
          prev.map((s) =>
            s.id === sourceId
              ? { ...s, enabled: true, active: true, connected: true, position: "primary" }
              : s.position === "primary" && s.enabled
              ? { ...s, position: "secondary" }
              : s
          )
        );
        enabledSourcesRef.current.add("screen");
        setConnectionState("Connected");
        setSourceHealth("Healthy");
        setIsCapturing(true);
        showToast("Screen capture enabled", "success");
      } else if (sourceId === "generic") {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
          audio: false,
        });
        sourceStreamsRef.current.set("generic", stream);

        const vid = document.createElement("video");
        vid.srcObject = stream;
        vid.autoplay = true;
        vid.playsInline = true;
        vid.style.display = "none";
        document.body.appendChild(vid);
        sourceVideosRef.current.set("generic", vid);

        setSources((prev) => {
          const hasPrimary = prev.some((s) => s.enabled && s.position === "primary");
          return prev.map((s) =>
            s.id === sourceId
              ? { ...s, enabled: true, active: true, connected: true, position: hasPrimary ? "secondary" : "primary" }
              : s
          );
        });
        enabledSourcesRef.current.add("generic");
        setConnectionState("Connected");
        setSourceHealth("Healthy");
        setIsCapturing(true);
        showToast("Generic webcam enabled", "success");
      } else if (sourceId === "gopro") {
        const detection = await invoke<GoProDetection>("detect_gopro");

        if (detection.camera_named && detection.camera_index !== null) {
          const [w, h] = resolution.split("x").map(Number);
          await invoke("init_uvc_source", {
            cameraIndex: detection.camera_index,
            width: w,
            height: h,
            fps: 30,
          });
          await invoke("connect_uvc_source");

          setSources((prev) => {
            const hasPrimary = prev.some((s) => s.enabled && s.position === "primary");
            return prev.map((s) =>
              s.id === sourceId
                ? { ...s, enabled: true, active: true, connected: true, position: hasPrimary ? "secondary" : "primary" }
                : s
            );
          });
          enabledSourcesRef.current.add("gopro");
          setConnectionState("Connected");
          setSourceHealth("Healthy");
          setIsCapturing(true);
          showToast("GoPro connected via native UVC", "success");
        } else if (detection.usb_vid_match) {
          showToast(
            "Hero 8 detected (RNDIS mode). Opening screen capture for GoPro Utility window.",
            "info"
          );

          const stream = await navigator.mediaDevices.getDisplayMedia({
            video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
            audio: false,
          });
          sourceStreamsRef.current.set("screen-fallback", stream);

          const vid = document.createElement("video");
          vid.srcObject = stream;
          vid.autoplay = true;
          vid.playsInline = true;
          vid.style.display = "none";
          document.body.appendChild(vid);
          sourceVideosRef.current.set("screen-fallback", vid);

          setSources((prev) => {
            const hasPrimary = prev.some((s) => s.enabled && s.position === "primary");
            return prev.map((s) =>
              s.id === "screen"
                ? { ...s, enabled: true, active: true, connected: true, position: hasPrimary ? "secondary" : "primary" }
                : s.id === sourceId
                ? { ...s, enabled: true, active: true, connected: true, position: "inactive" }
                : s
            );
          });
          enabledSourcesRef.current.add("screen-fallback");
          setConnectionState("Connected");
          setSourceHealth("Healthy");
          setIsCapturing(true);
          showToast("Screen capture active - position GoPro Utility window in view", "success");
        } else {
          showToast(detection.message, "error");
          return;
        }
      } else {
        showToast(`${sourceId} not implemented yet`, "info");
        return;
      }

      setIsCapturing(true);
      setConnectionState("Connected");
      setSourceHealth("Healthy");
      showToast(`${sourceId} connected`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Failed to enable ${sourceId}: ${msg}`, "error");
    }
  };

  const disableSource = (sourceId: SourceType) => {
    const stream = sourceStreamsRef.current.get(sourceId);
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      sourceStreamsRef.current.delete(sourceId);
    }
    const vid = sourceVideosRef.current.get(sourceId);
    if (vid) {
      vid.remove();
      sourceVideosRef.current.delete(sourceId);
    }

    setSources((prev) =>
      prev.map((s) =>
        s.id === sourceId ? { ...s, enabled: false, active: false, connected: false, position: "inactive" } : s
      )
    );
    enabledSourcesRef.current.delete(sourceId);

    if (sourceId === "gopro") {
      invoke("disconnect_uvc_source").catch(console.error);
    }
    if (sourceId === "screen-fallback") {
      invoke("disconnect_uvc_source").catch(console.error);
    }

    const remaining = enabledSourcesRef.current.size;
    setIsCapturing(remaining > 0);
    setConnectionState(remaining > 0 ? "Connected" : "Disconnected");
    setSourceHealth(remaining > 0 ? "Healthy" : "Disconnected");
  };

  const toggleSource = async (sourceId: SourceType) => {
    const source = sources.find((s) => s.id === sourceId);
    if (!source) return;
    if (source.enabled) disableSource(sourceId);
    else await enableSource(sourceId);
  };

  const setSourcePosition = (
    sourceId: SourceType,
    position: "primary" | "secondary" | "inactive"
  ) => {
    setSources((prev) =>
      prev.map((s) => {
        if (s.id === sourceId) return { ...s, position };
        if (position === "primary" && s.id !== sourceId && s.position === "primary") {
          return { ...s, position: "secondary" };
        }
        return s;
      })
    );
  };

  // ---------------------------------------------------------------------------
  // Media management
  // ---------------------------------------------------------------------------

  const pathToUrl = (p: string) => convertFileSrc(p);

  const importMedia = async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [
          { name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] },
          { name: "Videos", extensions: ["mp4", "mov", "webm", "mkv", "avi", "m4v"] },
          { name: "All media", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "mp4", "mov", "webm", "mkv", "avi", "m4v"] },
        ],
      });
      if (!selected) return;
      const paths = (Array.isArray(selected) ? selected : [selected]).filter(Boolean);
      if (paths.length === 0) return;

      const newItems: MediaItem[] = [];
      for (const p of paths) {
        const id = `m${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(p);
        const name = p.split(/[\\/]/).pop() || id;
        const kind: MediaKind = isImage ? "image" : "video";
        const item: MediaItem = { id, name, kind, enabled: true, active: true, path: p };
        newItems.push(item);
        mediaElsRef.current.set(id, loadMediaElement(pathToUrl(p), kind));
      }

      mediaItemsRef.current = [...mediaItemsRef.current, ...newItems];
      setMediaItems(mediaItemsRef.current);
      setIsCapturing(true);
      setConnectionState("Connected");
      setSourceHealth("Healthy");
      showToast(`Imported ${newItems.length} file(s)`, "success");
    } catch (err) {
      showToast(`Import failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  };

  const loadMediaElement = (
    url: string,
    kind: MediaKind
  ): HTMLImageElement | HTMLVideoElement => {
    if (kind === "image") {
      const img = new Image();
      img.src = url;
      return img;
    }
    const vid = document.createElement("video");
    vid.src = url;
    vid.muted = true;
    vid.loop = true;
    vid.autoplay = true;
    vid.playsInline = true;
    vid.crossOrigin = "anonymous";
    vid.style.display = "none";
    document.body.appendChild(vid);
    vid.play().catch(() => {});
    return vid;
  };

  const toggleMedia = (id: string) => {
    mediaItemsRef.current = mediaItemsRef.current.map((m) =>
      m.id === id ? { ...m, enabled: !m.enabled, active: !m.enabled } : m
    );
    setMediaItems(mediaItemsRef.current);
    const remaining =
      mediaItemsRef.current.filter((m) => m.enabled).length +
      enabledSourcesRef.current.size;
    setIsCapturing(remaining > 0);
  };

  const removeMedia = (id: string) => {
    const el = mediaElsRef.current.get(id);
    if (el instanceof HTMLVideoElement) el.remove();
    mediaElsRef.current.delete(id);
    mediaItemsRef.current = mediaItemsRef.current.filter((m) => m.id !== id);
    setMediaItems(mediaItemsRef.current);
    const remaining =
      mediaItemsRef.current.filter((m) => m.enabled).length +
      enabledSourcesRef.current.size;
    setIsCapturing(remaining > 0);
  };

  // Drop media from library onto preview -> enable it in composition
  const handleMediaDrop = useCallback(
    (items: MediaItem[]) => {
      items.forEach((item) => {
        const already = mediaItemsRef.current.some((m) => m.id === item.id);
        if (!already) {
          mediaElsRef.current.set(item.id, loadMediaElement(pathToUrl(item.path), item.kind));
          mediaItemsRef.current = [...mediaItemsRef.current, item];
          setMediaItems(mediaItemsRef.current);
        }
        toggleMedia(item.id);
      });
      setIsCapturing(true);
      showToast(`${items.length} item(s) added to preview`, "success");
    },
    [pathToUrl, loadMediaElement, toggleMedia]
  );

  // ---------------------------------------------------------------------------
  // Recording
  // ---------------------------------------------------------------------------

  const stopCapture = useCallback(() => {
    if (recordingState.state === "recording" || recordingState.state === "paused") {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
    }

    enabledSourcesRef.current.forEach((id) => disableSource(id));
    enabledSourcesRef.current.clear();

    invoke("disconnect_screen_source").catch(console.error);
    invoke("disconnect_uvc_source").catch(console.error);

    setConnectionState("Disconnected");
    setFps(0);
    setIsCapturing(false);
    setRecordingState({ state: "idle", duration: 0, filePath: null, error: null });
  }, [recordingState]);

  const startCountdown = useCallback(
    (onComplete: () => void) => {
      let count = 3;
      setCountdownValue(count);
      setRecordingState((prev) => ({ ...prev, state: "countdown" }));
      const timer = window.setInterval(() => {
        count -= 1;
        if (count > 0) {
          setCountdownValue(count);
        } else {
          clearInterval(timer);
          setCountdownValue(null);
          setRecordingState({ state: "recording", duration: 0, filePath: null, error: null });
          onComplete();
        }
      }, 1000);
    },
    []
  );

  const startRecording = useCallback(() => {
    const primary = getPrimarySource();
    if (!primary) {
      showToast("No video source active. Please enable a camera source first.", "error");
      return;
    }

    startCountdown(() => {
      recordedChunksRef.current = [];
      const canvas = previewCanvasRef.current;
      if (!canvas) return;

      const stream = canvas.captureStream(30);
      const mimeType = "video/webm; codecs=vp9";

      try {
        const mediaRecorder = new MediaRecorder(stream, {
          mimeType: MediaRecorder.isTypeSupported(mimeType) ? mimeType : "video/webm",
        });

        mediaRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            recordedChunksRef.current.push(event.data);
          }
        };

        mediaRecorder.onstop = () => {
          const blob = new Blob(recordedChunksRef.current, { type: "video/webm" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `gopro-webcam-recording-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
          showToast("Recording saved to Downloads.", "success");
          setRecordingState((prev) => ({ ...prev, state: "idle", duration: 0 }));
        };

        mediaRecorder.onerror = () => {
          showToast("Recording error occurred. Check console.", "error");
          setRecordingState((prev) => ({ ...prev, state: "idle", error: "Recording failed" }));
        };

        mediaRecorderRef.current = mediaRecorder;
        mediaRecorder.start(1000);

        let duration = 0;
        recordingTimerRef.current = window.setInterval(() => {
          duration += 1;
          setRecordingState((prev) => ({ ...prev, duration }));
        }, 1000);

        showToast("Recording started!", "success");
      } catch (err) {
        showToast("Failed to start recording: " + String(err), "error");
        setRecordingState({ state: "idle", duration: 0, filePath: null, error: String(err) });
      }
    });
  }, [showToast, startCountdown, getPrimarySource]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setRecordingState((prev) => ({ ...prev, state: "stopped" }));
    showToast("Recording stopped! Saving file...", "info");
  }, [showToast]);

  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  // ---------------------------------------------------------------------------
  // Render loop lifecycle
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (isCapturing) {
      rafRef.current = requestAnimationFrame(renderFrame);
    } else if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isCapturing, renderFrame]);

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;

      if (e.key === "F11") {
        e.preventDefault();
        setIsPreviewMaximized((prev) => !prev);
      }
      if (e.key === "Escape") setIsPreviewMaximized(false);
      if ((e.key === "R" && e.shiftKey) || (e.key === "r" && e.ctrlKey)) {
        if (isCapturing && recordingState.state === "idle") startRecording();
      }
      if (e.key === "s" && !e.ctrlKey) setShowSettings((prev) => !prev);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isCapturing, recordingState, startRecording]);

  // ---------------------------------------------------------------------------
  // Cleanup
  // ---------------------------------------------------------------------------

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      enabledSourcesRef.current.forEach((id) => {
        const stream = sourceStreamsRef.current.get(id);
        if (stream) stream.getTracks().forEach((t) => t.stop());
        const vid = sourceVideosRef.current.get(id);
        if (vid) vid.remove();
      });
    };
  }, []);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const settingsProps: SettingsPanelProps = {
    outputResolution: resolution,
    onResolutionChange: (value) => {
      setResolution(value);
    },
    autoReconnect,
    onAutoReconnectChange: setAutoReconnect,
    isCapturing,
    onStopCapture: stopCapture,
  };

  const recordingProps: RecordingControlsProps = {
    state: recordingState.state,
    duration: recordingState.duration,
    isCapturing,
    onRecord: startRecording,
    onStop: stopRecording,
    countdownValue,
    error: recordingState.error,
  };

  const previewProps: PreviewPanelProps = {
    isCapturing,
    recording: recordingState.state === "recording",
    maximized: isPreviewMaximized,
    onMaximizeToggle: () => setIsPreviewMaximized((prev) => !prev),
    onDoubleClick: () => setIsPreviewMaximized((prev) => !prev),
  };

  return (
    <div className="app">
      {/* Countdown overlay */}
      {countdownValue !== null && (
        <div className="countdown-overlay" role="status" aria-live="polite">
          <div className="countdown-number">{countdownValue}</div>
          <div className="countdown-label">Recording starts in…</div>
        </div>
      )}

      {/* Recording indicator (top) */}
      {recordingState.state === "recording" && (
        <div className="recording-overlay" role="status" aria-live="polite">
          <span className="recording-dot" aria-hidden="true" />
          REC {formatDuration(recordingState.duration)}
        </div>
      )}

      {/* Toasts */}
      <ToastContainer toasts={toasts} />

      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">SG</div>
          <div className="brand-text">
            GoPro <strong>Webcam Studio</strong>
          </div>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn-icon"
            onClick={() => setShowSettings((prev) => !prev)}
            aria-label="Settings"
            title="Settings (S)"
          >
            ⚙
          </button>
        </div>
      </header>

      <div className="app-main">
        <div className="workspace">
          {/* Left: Sources */}
          <SourcePanel
            sources={sources}
            onToggle={toggleSource}
            onPositionChange={setSourcePosition}
          />

          {/* Center: Preview */}
          <PreviewPanel {...previewProps} />

          {/* Right: Controls */}
          <div className="controls-panel">
            <LayoutSelector layout={sceneLayout} onSelect={setSceneLayout} />
            <RecordingControls {...recordingProps} />
          </div>

          {/* Bottom: Media Library */}
          <MediaLibrary
            mediaItems={mediaItems}
            onToggle={toggleMedia}
            onRemove={removeMedia}
            onImport={importMedia}
            onDrop={handleMediaDrop}
            isCapturing={isCapturing}
          />

          {/* Status bar (full-width row) */}
          <div className="status-bar-panel">
            <StatusBar
              connectionState={connectionState}
              fps={fps}
              resolution={resolution}
              health={sourceHealth}
            />
          </div>
        </div>
      </div>

      {/* Settings (overlay panel) */}
      {showSettings && (
        <section className="panel settings-overlay" style={{ position: "fixed", inset: 0, zIndex: 400, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.6)" }}>
          <SettingsPanel {...settingsProps} onStopCapture={stopCapture} isCapturing={isCapturing} />
        </section>
      )}
    </div>
  );
}

export default App;