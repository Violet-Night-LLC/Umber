# StudiGo

**A Windows desktop studio for previewing a camera or shared screen, combining
it with local media, and recording the composite.**

StudiGo is a [Tauri 2](https://tauri.app) desktop application (Rust core +
React/TypeScript UI). The current build supports screen sharing, browser-visible
webcams, local media compositing, and WebM recording.

> **License:** Proprietary — see [`LICENSE`](LICENSE). Private, non-commercial,
> personal use only. Commercial use requires a license from Violet Knight LLC.

---

## Features

- **Camera sources** — use a GoPro or other webcam exposed to Windows as a
  browser-visible camera. For a Hero 8 using GoPro Webcam Utility, select the
  utility's preview window with the Screen source.
- **Multi-source compositing** — combine **GoPro + Screen + imported media**
  into one live preview with single, Picture-in-Picture, side-by-side, and 2×2
  grid layouts.
- **Media library** — import local **images and videos** via a native file
  picker, toggle them into the composite, and place them next to your camera
  feed.
- **Record the composite** — capture the live preview to a file with a
  3-second countdown, REC indicator, and duration timer. Recordings are
  video-only WebM files saved through the browser download flow.
- **Screen capture** — use any window or the full desktop as a source.

**Not available yet:** AI stitching has no current UI workflow, and the app
does not currently expose a DirectShow virtual camera to Zoom/Teams/OBS.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Shell | Tauri 2 (WebView2) |
| Core | Rust (tokio, rusb, nokhwa/MSMF) |
| UI | React 19 + TypeScript + Vite |
| Recording | WebView2 canvas capture + WebM |

---

## Getting Started

### Prerequisites

- Windows 10/11
- Rust toolchain (stable)
- Node.js ≥ 20 + npm
- GoPro Webcam Utility (for GoPro sources)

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

# Tauri builds the frontend and packages the desktop app
cd src-tauri
cargo tauri build
```

### Project structure

```
src-tauri/          Rust core: source detection, compositor, recording services
  src/lib.rs          Tauri commands + plugin wiring
  src/sources/        UVC (GoPro), screen, fake sources
  src/compositor.rs   Scene compositing
  src/output/         Virtual-camera queue/telemetry placeholder
ui/                 React + TypeScript frontend
  src/App.tsx         Main app: sources, media library, composite, recording
docs/               Scoping + architecture docs
```

---

## Usage

1. **Connect a source**: enable Screen, GoPro, or Generic Camera.
   - *Screen* opens the Windows share picker; choose a window or display.
   - *GoPro* connects only when Windows exposes a GoPro/Hero camera device.
   - For Hero 8, start GoPro Webcam Utility and use *Screen* to select its
     preview window if the camera is not listed as a webcam.
   - *Generic Camera* opens the default browser-visible webcam.
2. **Wait for LIVE**: recording stays disabled until the preview has drawn a
   real video frame.
3. **Import media**: click **Import Media**, select images/videos, then drag a
   media card onto the preview or toggle it in the library.
4. **Choose a layout**: Single, PiP, Side-by-Side, or 2x2 Grid.
5. **Record**: press **Record** (or `Shift+R`); after the countdown, press Stop.
   A WebM file is saved through the browser download flow.

> **Hero 8 note:** if the GoPro Webcam Utility does not expose a webcam device
> to Windows, use the **Screen** source and select the utility's preview window.

---

## Keyboard Shortcuts

| Action | Key |
|--------|-----|
| Start / stop recording | `Shift+R` or `Ctrl+R` |
| Maximize preview | `F11` (restore: `Esc`) |
| Toggle settings | `S` |

---

## Roadmap

- [x] Multi-source compositing (GoPro + Screen)
- [x] Media library import (images + videos) + compositing
- [x] Composite recording with countdown
- [ ] Native UVC capture pipeline and explicit camera-device picker
- [ ] DirectShow virtual camera registration (Zoom/Teams/OBS)
- [ ] NLE timeline for editing recorded/imported clips

---

## License

Proprietary. See [`LICENSE`](LICENSE). Copyright © 2026 Violet Knight LLC.