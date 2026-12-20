# Virtual Camera Status

The current StudiGo build does not expose its preview as a system webcam.
The Rust `VirtualCamManager` in `src-tauri/src/output/virtual_cam.rs` provides
frame queueing and telemetry scaffolding only; it does not register or run a
DirectShow source filter.

The old `spikes/T0-C` prototype has been removed. Its partial C++ filter was
not integrated with the app, and its build instructions were not a working
installation path.

Until a production filter is implemented and packaged, use StudiGo's own
preview and WebM recording. OBS Virtual Camera cannot ingest StudiGo output
unless a future app build provides a virtual-camera or stream output.

## Remaining implementation

- Implement a Windows DirectShow output filter and connect it to the app's
  composed frames.
- Add installer registration and lifecycle handling.
- Verify the camera appears in conferencing apps on a clean Windows machine.
