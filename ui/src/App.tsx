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
import { canRecordPreview } from "./previewRecordability.mjs";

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
  const lastRenderedAtRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const previewHasFrameRef = useRef(false);
  const recordingTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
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
  const [hasPreviewFrame, setHasPreviewFrame] = useState(false);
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
    (ctx: CanvasRenderingContext2D, sourceId: string, x: number, y: number, w: number, h: number): boolean => {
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
        return false;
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
      try {
        ctx.drawImage(el, Math.round(drawX), Math.round(drawY), Math.round(drawW), Math.round(drawH));
        return true;
      } catch {
        return false;
      }
    },
    []
  );

  const renderFrame = useCallback((now: number) => {
    if (now - lastRenderedAtRef.current < 1000 / 30) {
      rafRef.current = requestAnimationFrame(renderFrame);
      return;
    }
    lastRenderedAtRef.current = now;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const [width, height] = resolution.split("x").map(Number);
    const drawables = getActiveDrawables();
    const canvasW = width;
    const canvasH = height;

    if (canvas.width !== canvasW) canvas.width = canvasW;
    if (canvas.height !== canvasH) canvas.height = canvasH;

    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvasW, canvasH);
    let drewFrame = false;

    if (sceneLayout === "single") {
      const primary = drawables[0] ?? null;
      if (primary) drewFrame = drawSource(ctx, primary, 0, 0, canvasW, canvasH);
    } else if (sceneLayout === "pip") {
      const primary = drawables[0] ?? null;
      const secondary = drawables[1] ?? null;
      if (primary) drewFrame = drawSource(ctx, primary, 0, 0, canvasW, canvasH);
      if (secondary) {
        const pipW = canvasW * 0.3;
        const pipH = (pipW * height) / width;
        const pipX = canvasW - pipW - 16;
        const pipY = canvasH - pipH - 16;
        ctx.fillStyle = "#000";
        ctx.fillRect(pipX - 2, pipY - 2, pipW + 4, pipH + 4);
        drewFrame = drawSource(ctx, secondary, pipX, pipY, pipW, pipH) || drewFrame;
        ctx.strokeStyle = "#00ff88";
        ctx.lineWidth = 2;
        ctx.strokeRect(pipX, pipY, pipW, pipH);
      }
    } else if (sceneLayout === "side_by_side") {
      const halfW = canvasW / 2;
      if (drawables[0]) drewFrame = drawSource(ctx, drawables[0], 0, 0, halfW, canvasH);
      if (drawables[1]) drewFrame = drawSource(ctx, drawables[1], halfW, 0, halfW, canvasH) || drewFrame;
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
        if (drawables[idx]) drewFrame = drawSource(ctx, drawables[idx], sx, sy, sw, sh) || drewFrame;
        else {
          ctx.fillStyle = "#111119";
          ctx.fillRect(sx + 1, sy + 1, sw - 2, sh - 2);
        }
      });
    }

    if (previewHasFrameRef.current !== drewFrame) {
      previewHasFrameRef.current = drewFrame;
      setHasPreviewFrame(drewFrame);
    }
    updateFps();
    rafRef.current = requestAnimationFrame(renderFrame);
  }, [
    sources,
    sceneLayout,
    resolution,
    drawSource,
    getActiveDrawables,
    updateFps,
  ]);

  // ---------------------------------------------------------------------------
  // Source management
  // ---------------------------------------------------------------------------

  const connectStream = async (sourceId: SourceType, stream: MediaStream) => {
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    Object.assign(video.style, {
      position: "fixed",
      width: "1px",
      height: "1px",
      opacity: "0",
      pointerEvents: "none",
      left: "-2px",
      top: "-2px",
    });
    document.body.appendChild(video);
    sourceStreamsRef.current.set(sourceId, stream);
    sourceVideosRef.current.set(sourceId, video);

    try {
      await video.play();
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await new Promise<void>((resolve, reject) => {
          const timeout = window.setTimeout(
            () => reject(new Error("The source did not provide a video frame in time.")),
            8000
          );
          video.addEventListener(
            "loadeddata",
            () => {
              window.clearTimeout(timeout);
              resolve();
            },
            { once: true }
          );
        });
      }
      if (video.videoWidth === 0 || video.videoHeight === 0) {
        throw new Error("The selected source has no video frames.");
      }

      stream.getVideoTracks().forEach((track) => {
        track.addEventListener("ended", () => disableSource(sourceId), { once: true });
      });
    } catch (error) {
      sourceStreamsRef.current.delete(sourceId);
      sourceVideosRef.current.delete(sourceId);
      stream.getTracks().forEach((track) => track.stop());
      video.remove();
      throw error;
    }
  };

  const markSourceConnected = (sourceId: SourceType) => {
    setSources((prev) => {
      const hasPrimary = prev.some((source) => source.enabled && source.position === "primary");
      return prev.map((source) =>
        source.id === sourceId
          ? {
              ...source,
              enabled: true,
              active: true,
              connected: true,
              connecting: false,
              error: undefined,
              position: hasPrimary ? "secondary" : "primary",
            }
          : source
      );
    });
    enabledSourcesRef.current.add(sourceId);
    setIsCapturing(true);
    setConnectionState("Connected");
    setSourceHealth("Healthy");
  };

  const enableSource = async (sourceId: SourceType) => {
    setSources((prev) =>
      prev.map((source) =>
        source.id === sourceId
          ? { ...source, connecting: true, error: undefined }
          : source
      )
    );
    setConnectionState("Reconnecting");
    setSourceHealth("Degraded");

    try {
      if (sourceId === "screen") {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
          audio: false,
        });
        await connectStream(sourceId, stream);
        markSourceConnected(sourceId);
        showToast("Screen sharing is live. Drag media onto the preview to add it.", "success");
      } else if (sourceId === "generic") {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
          audio: false,
        });
        await connectStream(sourceId, stream);
        markSourceConnected(sourceId);
        showToast("Webcam is live.", "success");
      } else if (sourceId === "gopro") {
        let devices = await navigator.mediaDevices.enumerateDevices();
        let camera = devices.find(
          (device) =>
            device.kind === "videoinput" &&
            /gopro|hero/i.test(device.label)
        );
        if (!camera) {
          const permissionProbe = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
          permissionProbe.getTracks().forEach((track) => track.stop());
          devices = await navigator.mediaDevices.enumerateDevices();
          camera = devices.find(
            (device) =>
              device.kind === "videoinput" &&
              /gopro|hero/i.test(device.label)
          );
        }
        if (!camera) {
          const detection = await invoke<GoProDetection>("detect_gopro");
          const hint = detection.usb_vid_match
            ? "The GoPro is connected but is not exposed as a camera. Start GoPro Webcam Utility, then enable Screen and choose its preview window."
            : "Put the GoPro into Webcam mode and install/start GoPro Webcam Utility, then try again.";
          throw new Error(hint);
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: { exact: camera.deviceId },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });
        await connectStream(sourceId, stream);
        markSourceConnected(sourceId);
        showToast(`Connected to ${camera.label || "GoPro"}.`, "success");
      } else {
        throw new Error(`${sourceId} input is not supported yet.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSources((prev) =>
        prev.map((source) =>
          source.id === sourceId
            ? { ...source, enabled: false, active: false, connected: false, connecting: false, error: msg }
            : source
        )
      );
      setConnectionState(enabledSourcesRef.current.size > 0 ? "Connected" : "Disconnected");
      setSourceHealth(enabledSourcesRef.current.size > 0 ? "Healthy" : "Degraded");
      showToast(`Failed to enable ${sourceId}: ${msg}`, "error");
    }
  };

  const disableSource = (sourceId: SourceType) => {
    const stream = sourceStreamsRef.current.get(sourceId);
    sourceStreamsRef.current.delete(sourceId);
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
    const vid = sourceVideosRef.current.get(sourceId);
    if (vid) {
      vid.remove();
      sourceVideosRef.current.delete(sourceId);
    }

    setSources((prev) =>
      prev.map((s) =>
        s.id === sourceId
          ? { ...s, enabled: false, active: false, connected: false, connecting: false, error: undefined, position: "inactive" }
          : s
      )
    );
    enabledSourcesRef.current.delete(sourceId);
    const hasMedia = mediaItemsRef.current.some((item) => item.enabled);
    const remaining = enabledSourcesRef.current.size + Number(hasMedia);
    setIsCapturing(remaining > 0);
    if (remaining === 0) {
      previewHasFrameRef.current = false;
      setHasPreviewFrame(false);
    }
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
    Object.assign(vid.style, {
      position: "fixed",
      width: "1px",
      height: "1px",
      opacity: "0",
      pointerEvents: "none",
      left: "-2px",
      top: "-2px",
    });
    document.body.appendChild(vid);
    vid.play().catch(() => {});
    return vid;
  };

  const toggleMedia = (id: string) => {
    mediaItemsRef.current = mediaItemsRef.current.map((item) => {
      if (item.id !== id) return item;
      const enabled = !item.enabled;
      const element = mediaElsRef.current.get(id);
      if (element instanceof HTMLVideoElement) {
        if (enabled) void element.play().catch(() => {});
        else element.pause();
      }
      return { ...item, enabled, active: enabled };
    });
    setMediaItems(mediaItemsRef.current);
    const remaining =
      mediaItemsRef.current.filter((m) => m.enabled).length +
      enabledSourcesRef.current.size;
    setIsCapturing(remaining > 0);
    if (remaining === 0) {
      previewHasFrameRef.current = false;
      setHasPreviewFrame(false);
    }
  };

  const removeMedia = (id: string) => {
    const el = mediaElsRef.current.get(id);
    if (el instanceof HTMLVideoElement) {
      el.pause();
      el.remove();
    }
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
    (mediaIds: string[]) => {
      const selected = new Set(mediaIds);
      mediaItemsRef.current = mediaItemsRef.current.map((item) =>
        selected.has(item.id) ? { ...item, enabled: true, active: true } : item
      );
      selected.forEach((id) => {
        const element = mediaElsRef.current.get(id);
        if (element instanceof HTMLVideoElement) void element.play().catch(() => {});
      });
      setMediaItems(mediaItemsRef.current);
      if (selected.size > 0) {
        setIsCapturing(true);
        showToast(`${selected.size} item(s) added to the preview`, "success");
      }
    },
    [showToast]
  );

  // ---------------------------------------------------------------------------
  // Recording
  // ---------------------------------------------------------------------------

  const stopCapture = useCallback(() => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
      setCountdownValue(null);
    }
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
    mediaItemsRef.current = mediaItemsRef.current.map((item) => ({
      ...item,
      enabled: false,
      active: false,
    }));
    mediaElsRef.current.forEach((element) => {
      if (element instanceof HTMLVideoElement) element.pause();
    });
    setMediaItems(mediaItemsRef.current);

    invoke("disconnect_screen_source").catch(console.error);
    invoke("disconnect_uvc_source").catch(console.error);

    setConnectionState("Disconnected");
    setFps(0);
    setIsCapturing(false);
    previewHasFrameRef.current = false;
    setHasPreviewFrame(false);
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
          countdownTimerRef.current = null;
          setCountdownValue(null);
          if (!previewHasFrameRef.current) {
            const message = "The source stopped before recording could start.";
            setRecordingState({ state: "idle", duration: 0, filePath: null, error: message });
            showToast(message, "error");
            return;
          }
          setRecordingState({ state: "recording", duration: 0, filePath: null, error: null });
          onComplete();
        }
      }, 1000);
      countdownTimerRef.current = timer;
    },
    [showToast]
  );

  const startRecording = useCallback(() => {
    if (!canRecordPreview(isCapturing, previewHasFrameRef.current, previewCanvasRef.current)) {
      const message = "No live frame to record yet. Connect a source and wait for the preview to appear.";
      setRecordingState((prev) => ({ ...prev, error: message }));
      showToast(message, "error");
      return;
    }

    startCountdown(() => {
      recordedChunksRef.current = [];
      const canvas = previewCanvasRef.current;
      if (!canvas || canvas.width === 0 || canvas.height === 0) {
        setRecordingState({ state: "idle", duration: 0, filePath: null, error: "Preview canvas is not ready." });
        showToast("Preview canvas is not ready. Reconnect the source and try again.", "error");
        return;
      }

      let captureStream: MediaStream | null = null;
      try {
        const stream = canvas.captureStream(30);
        captureStream = stream;
        if (stream.getVideoTracks().length === 0) {
          throw new Error("Could not capture the preview.");
        }
        const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(
          (type) => MediaRecorder.isTypeSupported(type)
        );
        if (!mimeType) throw new Error("This WebView does not support WebM recording.");
        const mediaRecorder = new MediaRecorder(stream, {
          mimeType,
        });

        mediaRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            recordedChunksRef.current.push(event.data);
          }
        };

        mediaRecorder.onstop = () => {
          const blob = new Blob(recordedChunksRef.current, { type: "video/webm" });
          stream.getTracks().forEach((track) => track.stop());
          mediaRecorderRef.current = null;
          if (blob.size === 0) {
            showToast("Recording produced no video data. Reconnect the source and try again.", "error");
            setRecordingState({
              state: "idle",
              duration: 0,
              filePath: null,
              error: "No frames were recorded.",
            });
            return;
          }
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `gopro-webcam-recording-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
          showToast("Recording saved to Downloads.", "success");
          setRecordingState((prev) => ({ ...prev, state: "idle", duration: 0 }));
        };

        mediaRecorder.onerror = () => {
          stream.getTracks().forEach((track) => track.stop());
          if (recordingTimerRef.current) {
            clearInterval(recordingTimerRef.current);
            recordingTimerRef.current = null;
          }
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
        captureStream?.getTracks().forEach((track) => track.stop());
        showToast("Failed to start recording: " + String(err), "error");
        setRecordingState({ state: "idle", duration: 0, filePath: null, error: String(err) });
      }
    });
  }, [showToast, startCountdown, isCapturing]);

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
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      enabledSourcesRef.current.forEach((id) => {
        const stream = sourceStreamsRef.current.get(id);
        if (stream) stream.getTracks().forEach((t) => t.stop());
        const vid = sourceVideosRef.current.get(id);
        if (vid) vid.remove();
      });
      mediaElsRef.current.forEach((element) => {
        if (element instanceof HTMLVideoElement) element.remove();
      });
      mediaRecorderRef.current?.stream.getTracks().forEach((track) => track.stop());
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
    canRecord: canRecordPreview(isCapturing, hasPreviewFrame, previewCanvasRef.current),
    onRecord: startRecording,
    onStop: stopRecording,
    countdownValue,
    error: recordingState.error,
  };

  const previewProps: PreviewPanelProps = {
    canvasRef: previewCanvasRef,
    isCapturing,
    hasFrame: hasPreviewFrame,
    recording: recordingState.state === "recording",
    maximized: isPreviewMaximized,
    onMaximizeToggle: () => setIsPreviewMaximized((prev) => !prev),
    onDoubleClick: () => setIsPreviewMaximized((prev) => !prev),
    onDropMedia: handleMediaDrop,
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