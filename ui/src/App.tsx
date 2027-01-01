import { useRef, useState, useCallback, useEffect } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

import { SourcePanel, SourceType, SourceState } from "./components/SourcePanel";
import {
  MediaLibrary,
  MediaItem,
  MediaKind,
  ClipAudioState,
} from "./components/MediaLibrary";
import { LayoutSelector, SceneLayout } from "./components/LayoutSelector";
import { PreviewPanel, PreviewPanelProps } from "./components/PreviewPanel";
import { RecordingControls, RecordingControlsProps } from "./components/RecordingControls";
import { StatusBar, ConnectionState, HealthState } from "./components/StatusBar";
import { SettingsPanel, SettingsPanelProps, AudioSourceMode } from "./components/SettingsPanel";
import { ToastContainer, Toast } from "./components/ToastContainer";
import { canRecordPreview } from "./previewRecordability.mjs";
import {
  beginCountdown,
  beginRecording,
  COUNTDOWN_FROM,
  createBrowserRecorder,
  downloadStill,
  downloadWebm,
  failRecording,
  formatDuration,
  initialRecordingState,
  markStopped,
  nextCountdownValue,
  recordingFileName,
  resetRecording,
  stillFileName,
  withError,
} from "./features/recording/index.ts";
import type { BrowserRecorder, RecordingState } from "./features/recording/index.ts";
import { loadSaveFolder, planMediaSave, saveSaveFolder } from "./features/storage/index.ts";
import { computeFitRect, computeZoomCrop, type SourceCrop } from "./features/zoom/index.ts";
import { orderSceneDrawables } from "./features/reaction/index.ts";
import { BackgroundPanel } from "./components/BackgroundPanel";
import { FramingPanel } from "./components/FramingPanel";
import { AiHighlightsPanel } from "./components/AiHighlightsPanel";
import { CompanionPanel } from "./components/CompanionPanel";
import { TranscriptionPanel } from "./components/TranscriptionPanel";
import { ComparePanel } from "./components/ComparePanel";
import { ReactionPanel } from "./components/ReactionPanel";
import {
  DEFAULT_BACKGROUND_SETTINGS,
  backgroundAppliesTo,
  resolveEffectiveMode,
  type BackgroundSettings,
} from "./features/background/index.ts";
import {
  extractPersonMask,
  getSegmenter,
  type PersonMask,
} from "./features/background/segmenter.ts";
import {
  backgroundAssetReady,
  composeSourceWithBackground,
} from "./features/background/composite.ts";
import {
  DEFAULT_FRAMING_SETTINGS,
  FRAME_SMOOTH_FACTOR,
  MIN_FRAME_ZOOM,
  computeSubjectCrop,
  framingAppliesTo,
  getFaceDetector,
  lerpCrop,
  pickPrimaryFace,
  type FramingSettings,
} from "./features/framing/index.ts";

import "./App.css";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Result of preparing an imported clip for glitch-free playback. */
interface PreparedMedia {
  /** Path the preview should load (the original or a transcoded copy). */
  path: string;
  /** True when a WebView2-safe H.264/AAC transcode was produced. */
  transcoded: boolean;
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

  // Grab the current composited preview frame as a base64 JPEG for the AI
  // Companion's on-demand "eyes". Returns null when the canvas isn't ready.
  const captureFrame = useCallback((): string | null => {
    const canvas = previewCanvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    try {
      return canvas.toDataURL("image/jpeg", 0.7).split(",")[1] ?? null;
    } catch {
      return null;
    }
  }, []);
  const sourceVideosRef = useRef<Map<SourceType, HTMLVideoElement>>(new Map());
  const sourceStreamsRef = useRef<Map<SourceType, MediaStream>>(new Map());
  const sourceZoomRef = useRef<Record<string, number>>({});
  // Background replacement (person segmentation) — refs so the render loop and
  // the segmentation interval read current values without re-subscribing.
  const backgroundRef = useRef<BackgroundSettings>(DEFAULT_BACKGROUND_SETTINGS);
  const bgAssetElRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const bgMaskRef = useRef<{ sourceId: string; mask: PersonMask } | null>(null);
  // Auto-framing (face detection) — refs so the detection interval and the
  // render loop read current values without re-subscribing.
  const autoFrameRef = useRef(false);
  const framingSourceRef = useRef<string | null>(null);
  const framingTargetRef = useRef<Record<string, SourceCrop>>({});
  const framingSmoothRef = useRef<Record<string, SourceCrop>>({});
  const enabledCamerasRef = useRef<string[]>([]);
  const mediaItemsRef = useRef<MediaItem[]>([]);
  const mediaElsRef = useRef<Map<string, HTMLImageElement | HTMLVideoElement>>(new Map());
  const frameCountRef = useRef(0);
  const lastTimeRef = useRef(performance.now());
  const lastRenderedAtRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const previewHasFrameRef = useRef(false);
  const recordingTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<BrowserRecorder | null>(null);
  const toastIdRef = useRef(0);

  // State
  const [sources, setSources] = useState<SourceState[]>([
    { id: "screen", name: "Screen", enabled: false, active: false, connected: false, position: "inactive", zoom: 1 },
    { id: "gopro", name: "GoPro", enabled: false, active: false, connected: false, position: "inactive", zoom: 1 },
    { id: "generic", name: "Generic Camera", enabled: false, active: false, connected: false, position: "inactive", zoom: 1 },
    { id: "wifi", name: "WiFi", enabled: false, active: false, connected: false, position: "inactive", zoom: 1 },
    { id: "bluetooth", name: "Bluetooth", enabled: false, active: false, connected: false, position: "inactive", zoom: 1 },
  ]);

  // Mirror per-source zoom into a ref so the 30fps render loop (drawSource) can read
  // it without re-subscribing; the slider reads from `sources` state.
  useEffect(() => {
    const next: Record<string, number> = {};
    for (const source of sources) next[source.id] = source.zoom ?? 1;
    sourceZoomRef.current = next;
  }, [sources]);

  // Background replacement state + plumbing.
  const [background, setBackground] = useState<BackgroundSettings>(DEFAULT_BACKGROUND_SETTINGS);
  const [bgAssetPath, setBgAssetPath] = useState<string | null>(null);
  const [bgAssetErr, setBgAssetErr] = useState<string | null>(null);

  // Auto-framing state + plumbing.
  const [framing, setFraming] = useState<FramingSettings>(DEFAULT_FRAMING_SETTINGS);

  // Mirror background settings + eligible enabled cameras into refs for the
  // render loop and the segmentation interval.
  useEffect(() => {
    backgroundRef.current = background;
    enabledCamerasRef.current = sources
      .filter((s) => s.enabled && backgroundAppliesTo(s.id))
      .map((s) => s.id);
  }, [background, sources]);

  // Mirror auto-framing state + the primary eligible camera into refs for the
  // detection interval and the render loop.
  useEffect(() => {
    autoFrameRef.current = framing.enabled;
    framingSourceRef.current = framing.enabled
      ? (sources.find((s) => s.enabled && framingAppliesTo(s.id))?.id ?? null)
      : null;
  }, [framing.enabled, sources]);

  // Load/unload the background asset element when the user picks a new file.
  useEffect(() => {
    const prev = bgAssetElRef.current;
    if (prev instanceof HTMLVideoElement) {
      prev.pause();
      prev.remove();
    }
    bgAssetElRef.current = null;
    if (!bgAssetPath) {
      setBgAssetErr(null);
      return;
    }
    const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(bgAssetPath);
    const el = loadMediaElement(convertFileSrc(bgAssetPath), isImage ? "image" : "video");
    const failName = bgAssetPath.split(/[\\/]/).pop() ?? bgAssetPath;
    const onError = () => {
      console.error("[background] asset failed to load:", bgAssetPath);
      setBgAssetErr(
        `could not load "${failName}" — unsupported format for the WebView or unreadable file`
      );
    };
    const onOk = () => setBgAssetErr(null);
    el.addEventListener("error", onError, { once: true });
    el.addEventListener("load", onOk, { once: true });
    el.addEventListener("loadeddata", onOk, { once: true });
    bgAssetElRef.current = el;
    return () => {
      el.removeEventListener("error", onError);
      el.removeEventListener("load", onOk);
      el.removeEventListener("loadeddata", onOk);
      if (el instanceof HTMLVideoElement) {
        el.pause();
        el.remove();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bgAssetPath]);

  // Segment the primary eligible camera ~15fps while a background effect is
  // active; the render loop picks up the freshest mask each frame.
  const backgroundActive =
    background.mode !== "none" && sources.some((s) => s.enabled && backgroundAppliesTo(s.id));
  useEffect(() => {
    if (!backgroundActive) {
      bgMaskRef.current = null;
      return;
    }
    let cancelled = false;
    let timer: number | null = null;
    void (async () => {
      const segmenter = await getSegmenter();
      if (cancelled || !segmenter) return;
      timer = window.setInterval(() => {
        const sourceId = enabledCamerasRef.current[0];
        if (!sourceId) {
          bgMaskRef.current = null;
          return;
        }
        const vid = sourceVideosRef.current.get(sourceId as SourceType);
        if (!vid || vid.readyState < 2) return;
        try {
          const mask = extractPersonMask(segmenter.segmentForVideo(vid, performance.now()));
          bgMaskRef.current = mask ? { sourceId, mask } : null;
        } catch {
          // Transient decode hiccup — keep the previous mask for this tick.
        }
      }, 66);
    })();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
      bgMaskRef.current = null;
    };
  }, [backgroundActive]);

  // Auto-framing face detection (~12fps) on the primary eligible camera. Mirrors
  // the segmentation loop: the detector updates a target crop in framingTargetRef
  // that the 30fps render loop smooths toward, so framing stays fluid between
  // detections and never blocks the render loop.
  useEffect(() => {
    if (!framing.enabled) {
      framingTargetRef.current = {};
      framingSmoothRef.current = {};
      return;
    }
    let cancelled = false;
    let timer: number | null = null;
    void (async () => {
      const detector = await getFaceDetector();
      if (cancelled || !detector) return;
      timer = window.setInterval(() => {
        const sourceId = framingSourceRef.current;
        if (!sourceId) return;
        const vid = sourceVideosRef.current.get(sourceId as SourceType);
        if (!vid || vid.readyState < 2) return;
        try {
          const face = pickPrimaryFace(detector.detectForVideo(vid, performance.now()));
          if (!face) return; // keep the last target so framing doesn't snap back
          const zoom = sourceZoomRef.current[sourceId] ?? 1;
          const effZoom = Math.max(zoom, MIN_FRAME_ZOOM);
          framingTargetRef.current[sourceId] = computeSubjectCrop(face, {
            sourceWidth: vid.videoWidth,
            sourceHeight: vid.videoHeight,
            zoom: effZoom,
          });
        } catch {
          // A bad frame shouldn't stall the loop.
        }
      }, 83); // ~12fps
    })();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
      framingTargetRef.current = {};
      framingSmoothRef.current = {};
    };
  }, [framing.enabled]);

  const setSourceZoom = useCallback((sourceId: SourceType, zoom: number) => {
    setSources((prev) =>
      prev.map((source) => (source.id === sourceId ? { ...source, zoom } : source))
    );
  }, []);

  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [clipAudio, setClipAudio] = useState<Record<string, ClipAudioState>>({});
  const [sceneLayout, setSceneLayout] = useState<SceneLayout>("single");
  // Reaction mode: when true, enabled clips lead (left/primary slot) instead of
  // the camera. Toggled from the Reaction panel.
  const [mediaFirst, setMediaFirst] = useState<boolean>(false);
  const [fps, setFps] = useState<number>(0);
  const [resolution, setResolution] = useState<string>("1920x1080");
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [hasPreviewFrame, setHasPreviewFrame] = useState(false);
  const [connectionState, setConnectionState] = useState<ConnectionState>("Disconnected");
  const [sourceHealth, setSourceHealth] = useState<HealthState>("Uninitialized");
  const [autoReconnect, setAutoReconnect] = useState<boolean>(true);
  const [audioSource, setAudioSource] = useState<AudioSourceMode>("microphone");
  const [audioDeviceId, setAudioDeviceId] = useState<string>("");
  const [audioInputDevices, setAudioInputDevices] = useState<MediaDeviceInfo[]>([]);
  const systemAudioStreamRef = useRef<MediaStream | null>(null);
  const [recordingState, setRecordingState] = useState<RecordingState>({
    state: "idle",
    duration: 0,
    filePath: null,
    error: null,
  });
  const [countdownValue, setCountdownValue] = useState<number | null>(null);
  const [isPreviewMaximized, setIsPreviewMaximized] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [saveFolder, setSaveFolder] = useState<string | null>(() =>
    loadSaveFolder(window.localStorage)
  );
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
    return orderSceneDrawables(fixed, media, mediaFirst);
  }, [sources, mediaItems, mediaFirst]);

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
      const el = vid ?? img!;
      const zoom = sourceZoomRef.current[sourceId] ?? 1;

      // Auto-framing: advance the smoothed subject-centered crop once per frame
      // (null when framing is off / not applicable / no detection yet). Detection
      // runs on a slower interval writing into framingTargetRef; this lerps toward
      // it at render rate so motion stays fluid.
      let framingCrop: SourceCrop | null = null;
      if (
        autoFrameRef.current &&
        framingAppliesTo(sourceId) &&
        framingSourceRef.current === sourceId
      ) {
        const target = framingTargetRef.current[sourceId];
        if (target) {
          const effZoom = Math.max(zoom, MIN_FRAME_ZOOM);
          const prev = framingSmoothRef.current[sourceId] ?? computeZoomCrop(elW, elH, effZoom);
          framingCrop = lerpCrop(prev, target, FRAME_SMOOTH_FACTOR);
          framingSmoothRef.current[sourceId] = framingCrop;
        }
      }

      // Background replacement (GoPro / Generic Camera): composite the segmented person
      // over a blur/image/video/black/white backdrop. The preview canvas is what
      // recording captures, so effects flow into saved videos automatically. The
      // auto-framing crop (when active) is threaded through so the person mask and
      // the framed crop stay aligned.
      if (
        vid &&
        backgroundAppliesTo(sourceId) &&
        resolveEffectiveMode(backgroundRef.current, bgAssetElRef.current !== null) !== "none"
      ) {
        const maskEntry = bgMaskRef.current;
        const drawn = composeSourceWithBackground({
          ctx,
          el: vid,
          elW,
          elH,
          x,
          y,
          w,
          h,
          zoom,
          crop: framingCrop ?? undefined,
          settings: backgroundRef.current,
          asset: bgAssetElRef.current
            ? { el: bgAssetElRef.current, ready: backgroundAssetReady(bgAssetElRef.current) }
            : null,
          mask: maskEntry && maskEntry.sourceId === sourceId ? maskEntry.mask : null,
        });
        if (drawn) return true;
      }
      // Per-source zoom via the pure renderer math in features/zoom: aspect-fit into
      // the cell (computeFitRect), then crop the source. Auto-framing replaces the
      // center crop with a subject-centered one; otherwise this is the plain zoom.
      const crop = framingCrop ?? computeZoomCrop(elW, elH, zoom);
      const fit = computeFitRect(elW, elH, x, y, w, h);
      const isFullFrame = Math.abs(crop.sw - elW) < 0.5 && Math.abs(crop.sh - elH) < 0.5;
      try {
        if (isFullFrame) {
          ctx.drawImage(el, Math.round(fit.dx), Math.round(fit.dy), Math.round(fit.dw), Math.round(fit.dh));
        } else {
          ctx.drawImage(
            el,
            Math.round(crop.sx),
            Math.round(crop.sy),
            Math.round(crop.sw),
            Math.round(crop.sh),
            Math.round(fit.dx),
            Math.round(fit.dy),
            Math.round(fit.dw),
            Math.round(fit.dh)
          );
        }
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
        ctx.strokeStyle = "#ffa502";
        ctx.lineWidth = 2;
        ctx.strokeRect(pipX, pipY, pipW, pipH);
      }
    } else if (sceneLayout === "side_by_side") {
      const halfW = canvasW / 2;
      if (drawables[0]) drewFrame = drawSource(ctx, drawables[0], 0, 0, halfW, canvasH);
      if (drawables[1]) drewFrame = drawSource(ctx, drawables[1], halfW, 0, halfW, canvasH) || drewFrame;
      ctx.strokeStyle = "#ffa502";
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
      let optimized = 0;
      for (const p of paths) {
        const id = `m${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(p);
        const name = p.split(/[\\/]/).pop() || id;
        const kind: MediaKind = isImage ? "image" : "video";

        // Phone/camera .mov (and .avi/.mkv) files are often HEVC, ProRes, 10-bit
        // or variable-frame-rate — codecs WebView2 can't decode smoothly (frozen
        // frames, stutter, missing video). Probe the file and transcode to a
        // safe H.264/AAC MP4 before loading. If preparation fails we still load
        // the original so the clip shows up rather than vanishing.
        let loadPath = p;
        if (!isImage) {
          try {
            const prep = await invoke<PreparedMedia>("prepare_media", { path: p });
            if (prep.transcoded) {
              loadPath = prep.path;
              optimized += 1;
            }
          } catch {
            showToast(`Could not optimize ${name}; playing original`, "error");
          }
        }

        const item: MediaItem = { id, name, kind, enabled: true, active: true, path: p };
        newItems.push(item);
        const el = loadMediaElement(pathToUrl(loadPath), kind);
        mediaElsRef.current.set(id, el);
        if (el instanceof HTMLVideoElement) initClipAudio(id, el);
      }

      mediaItemsRef.current = [...mediaItemsRef.current, ...newItems];
      setMediaItems(mediaItemsRef.current);
      setIsCapturing(true);
      setConnectionState("Connected");
      setSourceHealth("Healthy");
      const optimizedNote =
        optimized > 0 ? ` · ${optimized} optimized for smooth playback` : "";
      showToast(`Imported ${newItems.length} file(s)${optimizedNote}`, "success");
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
    vid.muted = false;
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

  // Attempt unmuted playback for imported clips. WebView2 may block autoplay
  // with sound; in that case fall back to muted playback (frames keep drawing)
  // and mark the clip "sound blocked" so its controls can re-enable audio on
  // user interaction.
  const initClipAudio = (id: string, vid: HTMLVideoElement) => {
    vid.muted = false;
    vid.volume = 1;
    const markBlocked = () => {
      vid.muted = true;
      vid.play().catch(() => {});
      setClipAudio((prev) => ({
        ...prev,
        [id]: { volume: prev[id]?.volume ?? 1, muted: true, blocked: true },
      }));
    };
    vid
      .play()
      .then(() => {
        setClipAudio((prev) => ({
          ...prev,
          [id]: { volume: 1, muted: false, blocked: false },
        }));
      })
      .catch(markBlocked);
  };

  const applyClipAudio = (
    id: string,
    next: { volume?: number; muted?: boolean }
  ) => {
    const el = mediaElsRef.current.get(id);
    if (el instanceof HTMLVideoElement) {
      if (next.volume !== undefined) el.volume = next.volume;
      if (next.muted === false) {
        el.muted = false;
        el.play().catch(() => {});
      } else if (next.muted === true) {
        el.muted = true;
      }
    }
    setClipAudio(
      (prev) => {
        const cur = prev[id] ?? { volume: 1, muted: false, blocked: false };
        return {
          ...prev,
          [id]: {
            volume: next.volume ?? cur.volume,
            muted: next.muted ?? cur.muted,
            blocked: false,
          },
        };
      }
    );
  };

  // Interacting with the volume slider is itself a user interaction, so
  // raising volume also re-enables sound for clips whose autoplay was blocked.
  const setClipVolume = (id: string, volume: number) => {
    applyClipAudio(id, volume > 0 ? { volume, muted: false } : { volume });
  };

  const toggleClipMute = (id: string) => {
    const el = mediaElsRef.current.get(id);
    const currentlyMuted = el instanceof HTMLVideoElement ? el.muted : true;
    applyClipAudio(id, { muted: !currentlyMuted });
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
    setClipAudio((prev) => {
      if (!(id in prev)) return prev;
      const rest = { ...prev };
      delete rest[id];
      return rest;
    });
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

  // Restart every enabled video clip from t=0 so commentary lines up with the
  // clip. Used by the Reaction panel and automatically when recording begins.
  const restartSceneClips = useCallback(() => {
    for (const item of mediaItems) {
      if (!item.enabled || item.kind !== "video") continue;
      const el = mediaElsRef.current.get(item.id);
      if (el instanceof HTMLVideoElement) {
        try {
          el.currentTime = 0;
          el.play().catch(() => {});
        } catch {
          // Best-effort: a clip that isn't ready simply won't restart.
        }
      }
    }
  }, [mediaItems]);

  const stopCapture = useCallback(() => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
      setCountdownValue(null);
    }
    if (mediaRecorderRef.current?.active) {
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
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
    setRecordingState(initialRecordingState());
  }, []);

  const startCountdown = useCallback(
    (onComplete: () => void) => {
      let count = COUNTDOWN_FROM;
      setCountdownValue(count);
      setRecordingState((prev) => beginCountdown(prev));
      const timer = window.setInterval(() => {
        const next = nextCountdownValue(count);
        count = next ?? 0;
        if (next !== null) {
          setCountdownValue(next);
          return;
        }
        clearInterval(timer);
        countdownTimerRef.current = null;
        setCountdownValue(null);
        if (!previewHasFrameRef.current) {
          const message = "The source stopped before recording could start.";
          setRecordingState((prev) => resetRecording(prev, message));
          showToast(message, "error");
          return;
        }
        setRecordingState(() => beginRecording());
        onComplete();
      }, 1000);
      countdownTimerRef.current = timer;
    },
    [showToast]
  );

  const saveCapturedFile = useCallback(
    async (blob: Blob, fileName: string, downloadFallback: (b: Blob) => void) => {
      const plan = planMediaSave(saveFolder);
      if (plan.mode === "invoke") {
        try {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          await invoke<string>("save_media_file", {
            folder: plan.folder,
            file_name: fileName,
            data: bytes,
          });
          showToast(`Saved to ${plan.folder}`, "success");
        } catch (err) {
          showToast("Could not save to the chosen folder: " + String(err), "error");
        }
      } else {
        downloadFallback(blob);
        showToast("Saved to Downloads.", "success");
      }
    },
    [saveFolder, showToast]
  );

  const startRecording = useCallback(() => {
    if (!canRecordPreview(isCapturing, previewHasFrameRef.current, previewCanvasRef.current)) {
      const message = "No live frame to record yet. Connect a source and wait for the preview to appear.";
      setRecordingState((prev) => withError(prev, message));
      showToast(message, "error");
      return;
    }

    startCountdown(async () => {
      const canvas = previewCanvasRef.current;
      if (!canvas || canvas.width === 0 || canvas.height === 0) {
        setRecordingState((prev) => resetRecording(prev, "Preview canvas is not ready."));
        showToast("Preview canvas is not ready. Reconnect the source and try again.", "error");
        return;
      }

      // Align reaction commentary: restart any enabled clips from the top.
      restartSceneClips();

      let captureStream: MediaStream | null = null;
      try {
        const videoStream = canvas.captureStream(30);
        captureStream = videoStream;
        // Add audio according to the selected source: microphone (optionally a
        // specific device), a system-audio loopback, or both. Every capture is
        // best-effort — a failure never blocks the video recording.
        const addAudioTracks = (stream: MediaStream) => {
          stream.getAudioTracks().forEach((track) => videoStream.addTrack(track));
        };
        if (audioSource === "microphone" || audioSource === "both") {
          try {
            const micStream = await navigator.mediaDevices.getUserMedia(
              audioDeviceId
                ? { audio: { deviceId: { exact: audioDeviceId } } }
                : { audio: true },
            );
            addAudioTracks(micStream);
          } catch {
            showToast("Microphone unavailable; recording without it.", "error");
          }
        }
        if (audioSource === "system" || audioSource === "both") {
          const sysStream = systemAudioStreamRef.current;
          if (sysStream && sysStream.getAudioTracks().some((t) => t.readyState === "live")) {
            addAudioTracks(sysStream);
          } else {
            showToast(
              "System audio is not active — pick it in Settings and share audio, or switch the source to a microphone.",
              "error",
            );
          }
        }
        const recorder = createBrowserRecorder(videoStream, {
          onStop: (blob) => {
            mediaRecorderRef.current = null;
            if (recordingTimerRef.current) {
              clearInterval(recordingTimerRef.current);
              recordingTimerRef.current = null;
            }
            if (blob.size === 0) {
              showToast("Recording produced no video data. Reconnect the source and try again.", "error");
              setRecordingState((prev) => resetRecording(prev, "No frames were recorded."));
              return;
            }
            void saveCapturedFile(blob, recordingFileName(new Date()), downloadWebm);
            setRecordingState((prev) => resetRecording(prev));
          },
          onError: () => {
            if (recordingTimerRef.current) {
              clearInterval(recordingTimerRef.current);
              recordingTimerRef.current = null;
            }
            showToast("Recording error occurred. Check console.", "error");
            setRecordingState((prev) => failRecording(prev, "Recording failed"));
          },
        });
        mediaRecorderRef.current = recorder;
        recorder.start();

        let duration = 0;
        recordingTimerRef.current = window.setInterval(() => {
          duration += 1;
          setRecordingState((prev) => ({ ...prev, duration }));
        }, 1000);

        showToast("Recording started!", "success");
      } catch (err) {
        captureStream?.getTracks().forEach((track) => track.stop());
        showToast("Failed to start recording: " + String(err), "error");
        setRecordingState((prev) => resetRecording(prev, String(err)));
      }
    });
  }, [showToast, startCountdown, isCapturing, saveCapturedFile, restartSceneClips, audioSource, audioDeviceId]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current?.active) {
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setRecordingState((prev) => markStopped(prev));
    showToast("Recording stopped! Saving file...", "info");
  }, [showToast]);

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
      if (e.key === "Escape") {
        if (showSettings) setShowSettings(false);
        else setIsPreviewMaximized(false);
      }
      if ((e.key === "R" && e.shiftKey) || (e.key === "r" && e.ctrlKey)) {
        if (isCapturing && recordingState.state === "idle") startRecording();
      }
      if (e.key === "s" && !e.ctrlKey) setShowSettings((prev) => !prev);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isCapturing, recordingState, startRecording, showSettings]);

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

  const chooseSaveFolder = useCallback(async () => {
    try {
      const picked = await open({
        directory: true,
        title: "Choose where recordings and stills are saved",
      });
      if (typeof picked === "string" && picked.trim().length > 0) {
        setSaveFolder(picked);
        saveSaveFolder(window.localStorage, picked);
        showToast("Save folder updated.", "success");
      }
    } catch (err) {
      showToast("Could not open the folder picker: " + String(err), "error");
    }
  }, [showToast]);

  const resetSaveFolder = useCallback(() => {
    setSaveFolder(null);
    saveSaveFolder(window.localStorage, null);
    showToast("Save folder reset to Downloads.", "success");
  }, [showToast]);

  // ---- Audio source: device list + system-audio loopback capture -----------

  // Populate the microphone dropdown. deviceId is always available; friendly
  // labels only appear after the user grants mic permission, so fall back to an
  // index-based name until then.
  const refreshAudioDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputDevices(devices.filter((d) => d.kind === "audioinput"));
    } catch {
      // Enumeration unavailable; keep the current list.
    }
  }, []);

  useEffect(() => {
    void refreshAudioDevices();
  }, [refreshAudioDevices, audioSource]);

  // Capture a system-audio loopback through the screen-share API (the same
  // getDisplayMedia the screen source already uses). Only the audio tracks are
  // kept; the video track is stopped immediately. Runs from the source picker's
  // change event so the browser's transient-activation requirement is met.
  const captureSystemAudio = useCallback(async () => {
    systemAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
    systemAudioStreamRef.current = null;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      stream.getVideoTracks().forEach((t) => t.stop());
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        showToast(
          "No system audio was shared. Pick a surface and turn on the audio-sharing option, or use a microphone.",
          "error",
        );
        return;
      }
      systemAudioStreamRef.current = stream;
      audioTracks.forEach((t) => {
        t.onended = () => {
          if (systemAudioStreamRef.current === stream) systemAudioStreamRef.current = null;
        };
      });
      showToast("System audio captured.", "success");
    } catch (err) {
      showToast("System audio capture failed: " + String(err), "error");
    }
  }, [showToast]);

  const handleAudioSourceChange = useCallback(
    (mode: AudioSourceMode) => {
      setAudioSource(mode);
      if (mode === "system" || mode === "both") {
        void captureSystemAudio();
      }
    },
    [captureSystemAudio],
  );

  // Release the loopback stream when the source no longer needs it, and on unmount.
  useEffect(() => {
    if (audioSource !== "system" && audioSource !== "both") {
      systemAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
      systemAudioStreamRef.current = null;
    }
  }, [audioSource]);

  useEffect(() => {
    return () => {
      systemAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const settingsProps: SettingsPanelProps = {
    outputResolution: resolution,
    onResolutionChange: (value) => {
      setResolution(value);
    },
    autoReconnect,
    onAutoReconnectChange: setAutoReconnect,
    audioSource,
    onAudioSourceChange: handleAudioSourceChange,
    audioDevices: audioInputDevices.map((d, i) => ({
      deviceId: d.deviceId,
      label: d.label || `Microphone ${i + 1}`,
    })),
    audioDeviceId,
    onAudioDeviceChange: setAudioDeviceId,
    isCapturing,
    onStopCapture: stopCapture,
    onClose: () => setShowSettings(false),
    saveFolder,
    onChooseFolder: chooseSaveFolder,
    onResetFolder: resetSaveFolder,
  };

  const captureStill = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || canvas.width === 0) {
      showToast("No preview frame to capture yet.", "error");
      return;
    }
    try {
      canvas.toBlob((blob) => {
        if (!blob) {
          showToast("Could not capture the preview frame.", "error");
          return;
        }
        void saveCapturedFile(blob, stillFileName(new Date()), downloadStill);
      }, "image/png");
    } catch {
      // A tainted canvas (cross-origin image/video background) refuses toBlob.
      showToast(
        "Cannot capture while an image/video background is active — the preview canvas is cross-origin. Switch to None/Blur/Black/White and retry.",
        "error"
      );
    }
  }, [saveCapturedFile, showToast]);

  const recordingProps: RecordingControlsProps = {
    state: recordingState.state,
    duration: recordingState.duration,
    canRecord: canRecordPreview(isCapturing, hasPreviewFrame, previewCanvasRef.current),
    onRecord: startRecording,
    onStop: stopRecording,
    countdownValue,
    error: recordingState.error,
    onCaptureStill: captureStill,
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
          <div className="brand-mark" aria-hidden="true">
            <svg width="30" height="30" viewBox="0 0 1024 1024" fill="none" xmlns="http://www.w3.org/2000/svg">
              <rect x="0" y="0" width="1024" height="1024" rx="224" fill="#1a1512"/>
              <rect x="10" y="10" width="1004" height="1004" rx="214" fill="none" stroke="#33291f" stroke-width="14"/>
              <g stroke="#ffa502" stroke-width="46" stroke-linecap="round" stroke-linejoin="round" fill="none">
                <path d="M180 330 V180 H330"/>
                <path d="M694 180 H844 V330"/>
                <path d="M844 694 V844 H694"/>
                <path d="M330 844 H180 V694"/>
              </g>
              <path d="M420 360 L690 512 L420 664 Z" fill="#2dd4bf" stroke="#2dd4bf" stroke-width="32" stroke-linejoin="round"/>
            </svg>
          </div>
          <div className="brand-text">
            <strong>Kinera</strong>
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
            onZoomChange={setSourceZoom}
          />

          {/* Center: Preview */}
          <PreviewPanel {...previewProps} />

          {/* Right: Controls */}
          <div className="controls-panel">
            <LayoutSelector layout={sceneLayout} onSelect={setSceneLayout} />
            {mediaItems.length > 0 && (
              <ReactionPanel
                active={mediaItems.some((m) => m.enabled)}
                mediaFirst={mediaFirst}
                onToggleSides={() => setMediaFirst((v) => !v)}
                onRestartClips={restartSceneClips}
              />
            )}
            <RecordingControls {...recordingProps} />
            <BackgroundPanel
              settings={background}
              onChange={setBackground}
              assetPath={bgAssetPath}
              onAssetChange={setBgAssetPath}
              assetError={bgAssetErr}
            />
            <FramingPanel settings={framing} onChange={setFraming} />
            <AiHighlightsPanel onNotify={showToast} />
            <CompanionPanel onNotify={showToast} captureFrame={captureFrame} />
            <TranscriptionPanel onNotify={showToast} />
            <ComparePanel onNotify={showToast} />
          </div>

          {/* Bottom: Media Library */}
          <MediaLibrary
            mediaItems={mediaItems}
            onToggle={toggleMedia}
            onRemove={removeMedia}
            onImport={importMedia}
            clipAudio={clipAudio}
            onClipVolume={setClipVolume}
            onClipMuteToggle={toggleClipMute}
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
        <section className="panel settings-overlay" style={{ position: "fixed", inset: 0, zIndex: 400, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.6)" }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowSettings(false);
          }}
        >
          <SettingsPanel {...settingsProps} onStopCapture={stopCapture} isCapturing={isCapturing} />
        </section>
      )}
    </div>
  );
}

export default App;