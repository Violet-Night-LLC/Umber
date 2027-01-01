<p align="center"><img src="ui/public/kinera-logo.svg" width="80" alt="Kinera"></p>

<h1 align="center">Kinera</h1>

<h2 align="center">Every frame, directed.</h2>

A camera-agnostic Windows desktop studio: live composite previews from any
source, on-device background effects, AI clip stitching, and recordings &
stills saved wherever you choose.

Kinera is a [Tauri 2](https://tauri.app) desktop application (Rust core +
React/TypeScript UI). Everything runs locally — no cloud services, no accounts,
no per-minute fees. Your camera feeds, recordings, and AI processing never
leave your machine.

> **License:** Apache-2.0 — see [`LICENSE`](LICENSE). Free and open source;
> commercial use is permitted. Copyright © 2026 Violet Knight LLC.

---

## Features

### Sources & layout

- **Camera-agnostic sources** — Screen (any window or the full desktop),
  Generic Camera (any browser-visible webcam), and GoPro (Hero series exposed
  through GoPro Webcam Utility), plus WiFi and Bluetooth source slots.
- **Multi-source compositing** — single, Picture-in-Picture, side-by-side, and
  2×2 grid layouts.
- **Per-source zoom & crop** — correct fisheye distortion or frame in on any
  source (1.0×–2.5×, 0.05 steps) without touching camera-side menus.
- **Media library** — import local images and videos via a native file picker
  and toggle them into the composite.

### On-device AI (fully local)

- **Background replacement** — blur, black, white, or replace the background
  with an image or video. Person segmentation runs on-device with MediaPipe
  (`@mediapipe/tasks-vision`, model bundled with the app); no frames are
  uploaded anywhere.
- **AI clip stitching** — hand local vision models (via
  [Ollama](https://ollama.com)) a set of clips and a direction; the agent
  selects and orders segments, and ffmpeg produces the highlight reel.
  Optional — everything else works without it.

### Capture

- **Record the composite** — video-only WebM with a 3-second countdown, REC
  indicator, and duration timer.
- **Still capture** — grab the current preview frame as a full-resolution PNG,
  with zoom and background effects baked in.
- **Configurable save folder** — recordings and stills go to the OS Downloads
  folder by default, or to any folder you pick in Settings. The choice is
  persisted between sessions.
- **Settings** — output resolution, save location, and auto-reconnect; close
  with ✕, `Esc`, a backdrop click, or the gear button.

**Not available yet:** Kinera does not currently expose a DirectShow virtual
camera to Zoom/Teams/OBS (see [`VIRTUAL_CAMERA.md`](VIRTUAL_CAMERA.md)).

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Shell | Tauri 2 (WebView2) |
| Core | Rust (tokio, rusb, nokhwa/MSMF) |
| UI | React 19 + TypeScript + Vite |
| Segmentation | MediaPipe tasks-vision (bundled, on-device) |
| AI stitch | Ollama local vision models (optional) |
| Recording | WebView2 canvas capture → WebM |
| Save routing | Tauri command + native folder dialog |
| Distribution | NSIS installer (`cargo tauri build`) |

---

## Getting Started

### Prerequisites

- Windows 10/11
- Rust toolchain (stable)
- Node.js ≥ 20 + npm
- GoPro Webcam Utility (only for GoPro sources)
- Ollama with a vision model (only for AI clip stitching)

### Run in development

```bash
# Install UI dependencies once
cd ui
npm ci
cd ..

# From the repository root — launches the single desktop app
.\run-dev.bat
```

The launcher uses the repository-local `.cargo-home` cache so Windows ACL
problems in the global Cargo registry do not prevent package extraction. The
UI is served by Vite on port 5173 during development.

### Build for distribution

```bat
# Install UI dependencies once
cd ui
npm ci
cd ..
set "CARGO_HOME=%CD%\.cargo-home"

# Tauri builds the frontend and packages the NSIS installer
cd src-tauri
cargo tauri build
```

The installer lands in `src-tauri/target/release/bundle/nsis/`.

### Project structure

```
src-tauri/          Rust core: source detection, compositor, recording, AI agent
  src/lib.rs          Tauri commands + plugin wiring (incl. save_media_file)
  src/sources/        UVC (GoPro), screen, fake sources
  src/compositor.rs   Scene compositing
  src/ai_agent.rs     Ollama-driven clip direction
  src/editor.rs       ffmpeg segment extraction + concat
  src/output/         Virtual-camera queue/telemetry placeholder
ui/                 React + TypeScript frontend
  src/App.tsx         Main app: sources, media library, composite, recording
  src/features/       Pure logic: recording, zoom, background, storage
  src/components/     Panels: recording, background, AI stitch, settings
  public/             Static assets (kinera-logo.svg)
  tests/              node --test suites (pure logic, no DOM)
docs/               Scoping + architecture docs
landing/            Static marketing landing page (deploy anywhere)
```

---

## Usage

1. **Connect a source**: enable Screen, GoPro, Generic Camera, or a slot in
   the source panel.
   - *Screen* opens the Windows share picker; choose a window or display.
   - *GoPro* connects only when Windows exposes a GoPro/Hero camera device.
   - For Hero 8, start GoPro Webcam Utility and use *Screen* to select its
     preview window if the camera is not listed as a webcam.
   - *Generic Camera* opens the default browser-visible webcam.
2. **Wait for LIVE**: recording stays disabled until the preview has drawn a
   real video frame.
3. **Import media**: click **Import Media**, select images/videos, then drag a
   media card onto the preview or toggle it in the library.
4. **Choose a layout**: Single, PiP, Side-by-Side, or 2×2 Grid. Zoom in with
   the per-source slider to correct fisheye lenses.
5. **(Optional) Background effects**: open the BACKGROUND panel and pick
   Blur / Black / White / Image / Video. The first run loads the on-device
   segmenter; image/video backgrounds load through the asset protocol and
   surface an inline error if a file cannot be read.
6. **(Optional) AI stitch**: open the AI STITCH panel, select clips, give a
   direction, and let the local Ollama model build the edit.
7. **Pick a save folder**: open Settings (`S` or ⚙) → Save location →
   **Choose…**. Without one, captures use the OS Downloads folder.
8. **Record / capture**: press **Record** (or `Shift+R`); after the countdown,
   press Stop. **📸 Capture still** grabs the current frame as a PNG.

> **Hero 8 note:** if the GoPro Webcam Utility does not expose a webcam device
> to Windows, use the **Screen** source and select the utility's preview window.

---

## Keyboard Shortcuts

| Action | Key |
|--------|-----|
| Start / stop recording | `Shift+R` or `Ctrl+R` |
| Maximize preview | `F11` |
| Close settings / restore preview | `Esc` |
| Toggle settings | `S` |

---

## Roadmap

- [x] Multi-source compositing (camera + screen + media)
- [x] Media library import (images + videos) + compositing
- [x] Composite recording with countdown
- [x] On-device background replacement (MediaPipe segmentation)
- [x] AI clip stitching with local vision models (Ollama)
- [x] Per-source zoom/crop (fisheye correction)
- [x] Still capture + configurable save folder
- [x] Brand identity — Kinera (cinematic-warm, viewfinder + play mark)
- [ ] Native UVC capture pipeline and explicit camera-device picker
- [ ] DirectShow virtual camera registration (Zoom/Teams/OBS)
- [ ] NLE timeline for editing recorded/imported clips

---

## License

Apache License 2.0 — see [`LICENSE`](LICENSE). Copyright © 2026 Violet Knight LLC. Free and open source; commercial use is permitted.
