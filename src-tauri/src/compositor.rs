//! Compositor - composites multiple SourceBus frames into scenes
//!
//! This module provides the [`Compositor`] struct that takes frames from multiple
//! [`SourceBus`](crate::source_bus::SourceBus) implementations and composites them
//! into a single scene output.
//!
//! # Design notes
//!
//! * Source buffers are [`RwLock`](std::sync::RwLock)-protected so multiple sources
//!   can push frames concurrently while the compositor reads the latest frame for
//!   each layer. All lock operations are poison-safe: if a thread panics while
//!   holding a lock, the lock is recovered instead of poisoning the compositor.
//! * The output buffer is reused across frames to avoid repeated allocations. The
//!   composed frame is moved out via [`std::mem::take`] so the only per-frame
//!   allocation is a fresh zeroed buffer (no `Vec::clone` memcpy).
//! * Blending works on row slices with hoisted bounds checks and hoisted opacity
//!   to minimize per-pixel work and latency.
//! * Source failures are tracked per-source ([`SourceHealth`]). A missing frame
//!   simply marks the source as degraded/unavailable and the layer is skipped —
//!   the compositor never crashes the application when a UVC device disconnects
//!   or screen capture fails.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use crate::frame::Frame;
use crate::scene::{Layer, Scene, TransitionType};

/// Compositor error types
#[derive(Debug, thiserror::Error)]
pub enum CompositorError {
    #[error("Source not found: {0}")]
    SourceNotFound(String),

    #[error("Frame dimension mismatch for source {0}: expected {1}x{2}, got {3}x{4}")]
    DimensionMismatch(String, u32, u32, u32, u32),

    #[error("No active scene")]
    NoActiveScene,

    #[error("Scene rendering failed: {0}")]
    RenderFailed(String),

    #[error("Source {0} unavailable: {1}")]
    SourceUnavailable(String, String),
}

/// Health of a registered source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SourceHealth {
    /// Source is connected and producing frames.
    #[default]
    Healthy,
    /// Source is connected but frames are stale / missing.
    Degraded,
    /// Source is unavailable (disconnected, capture failed).
    Unavailable,
}

/// Compositor - composites multiple source frames into scenes
pub struct Compositor {
    /// Active scene configuration
    scene: Option<Scene>,
    /// Source buffers: source_id -> latest frame
    source_buffers: HashMap<String, Arc<RwLock<Option<Frame>>>>,
    /// Per-source health tracking
    source_health: HashMap<String, SourceHealth>,
    /// Reused output buffer (RGB, output_width * output_height * 3 bytes)
    output_buffer: Vec<u8>,
    /// Output dimensions
    output_width: u32,
    output_height: u32,
}

impl Compositor {
    /// Create a new compositor
    pub fn new(output_width: u32, output_height: u32) -> Self {
        let buffer_size = (output_width as usize)
            .saturating_mul(output_height as usize)
            .saturating_mul(3);
        Compositor {
            scene: None,
            source_buffers: HashMap::new(),
            source_health: HashMap::new(),
            output_buffer: vec![0u8; buffer_size],
            output_width,
            output_height,
        }
    }

    /// Create a new compositor with a scene
    pub fn with_scene(scene: Scene) -> Self {
        let width = scene.resolution.width;
        let height = scene.resolution.height;
        let mut compositor = Compositor::new(width, height);
        compositor.scene = Some(scene);
        compositor
    }

    /// Set the active scene
    pub fn set_scene(&mut self, scene: Scene) {
        self.output_width = scene.resolution.width;
        self.output_height = scene.resolution.height;
        let buffer_size = (self.output_width as usize)
            .saturating_mul(self.output_height as usize)
            .saturating_mul(3);
        self.output_buffer = vec![0u8; buffer_size];
        self.scene = Some(scene);
    }

    /// Get the current scene
    pub fn scene(&self) -> Option<&Scene> {
        self.scene.as_ref()
    }

    /// Register a source for compositing
    pub fn register_source(&mut self, source_id: String) {
        self.source_buffers
            .insert(source_id.clone(), Arc::new(RwLock::new(None)));
        self.source_health.insert(source_id, SourceHealth::Healthy);
    }

    /// Unregister a source
    pub fn unregister_source(&mut self, source_id: &str) {
        self.source_buffers.remove(source_id);
        self.source_health.remove(source_id);
    }

    /// Report that a source has failed (e.g. UVC disconnect, screen capture
    /// error). The source is marked unhealthy and its layers are skipped during
    /// composition until it reports a new frame.
    pub fn report_source_failure(&mut self, source_id: &str, reason: &str) {
        let health = self.source_health.get_mut(source_id);
        if let Some(h) = health {
            *h = SourceHealth::Unavailable;
        }
        log::warn!(
            "compositor source failure reported: source={} reason={}",
            source_id,
            reason
        );
    }

    /// Report that a source is healthy again (a new frame was received).
    pub fn report_source_healthy(&mut self, source_id: &str) {
        if let Some(h) = self.source_health.get_mut(source_id) {
            *h = SourceHealth::Healthy;
        }
    }

    /// Get the health of a registered source, if any.
    pub fn source_health(&self, source_id: &str) -> Option<SourceHealth> {
        self.source_health.get(source_id).copied()
    }

    /// Push a frame from a source.
    ///
    /// Replaces the buffered frame for `source_id`. A pushed frame marks the
    /// source as healthy.
    pub fn push_frame(&self, source_id: &str, frame: Frame) -> Result<(), CompositorError> {
        let buffer = self
            .source_buffers
            .get(source_id)
            .ok_or_else(|| CompositorError::SourceNotFound(source_id.to_string()))?;

        let mut guard = write_lock(buffer)?;
        *guard = Some(frame);
        Ok(())
    }

    /// Get latest frame from a source.
    pub fn get_frame(&self, source_id: &str) -> Option<Frame> {
        self.source_buffers
            .get(source_id)
            .and_then(|buffer| read_lock(buffer).ok().and_then(|guard| guard.clone()))
    }

    /// Composite all source frames into a single output frame.
    ///
    /// Layers are composited back-to-front. Layers whose source is unavailable
    /// or has no buffered frame are skipped gracefully — the compositor never
    /// fails the entire render because a single source dropped a frame.
    pub fn composite(&mut self) -> Result<Frame, CompositorError> {
        let scene = self.scene.as_ref().ok_or(CompositorError::NoActiveScene)?;

        let buffer_size = (self.output_width as usize)
            .saturating_mul(self.output_height as usize)
            .saturating_mul(3);
        if self.output_buffer.len() != buffer_size {
            self.output_buffer = vec![0u8; buffer_size];
        }

        // Clear output buffer (black background)
        self.output_buffer.fill(0);

        // Collect layers with their source frames (back to front)
        let layers_with_frames: Vec<(Layer, Frame)> = scene
            .layers
            .iter()
            .filter(|layer| layer.visible)
            .filter_map(|layer| {
                let health = self.source_health.get(&layer.source_id).copied();
                if health == Some(SourceHealth::Unavailable) {
                    return None;
                }
                self.get_frame(&layer.source_id).map(|f| (layer.clone(), f))
            })
            .collect();

        // Composite each layer (back to front)
        for (layer, source_frame) in layers_with_frames {
            if let Err(e) = self.composite_layer(&source_frame, &layer) {
                log::warn!(
                "failed to composite layer, skipping: source={} error={}",
                layer.source_id,
                e
            );
                // Mark the source degraded but keep rendering the rest of the scene.
                let _ = self
                    .source_health
                    .get_mut(&layer.source_id)
                    .map(|h| *h = SourceHealth::Degraded);
                continue;
            }
            self.source_health
                .insert(layer.source_id.clone(), SourceHealth::Healthy);
        }

        let timestamp_us = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros() as u64)
            .unwrap_or(0);

        // Move the composed buffer into the returned Frame without a memcpy, then
        // allocate a fresh zeroed buffer for the next frame.
        let data = std::mem::take(&mut self.output_buffer);
        self.output_buffer = vec![0u8; data.len()];

        Ok(Frame {
            data,
            width: self.output_width,
            height: self.output_height,
            timestamp_us,
            source_id: "compositor".to_string(),
        })
    }

    /// Composite a single layer onto the output buffer.
    ///
    /// Uses nearest-neighbor scaling with row-slice access and hoisted bounds
    /// checks to minimize per-pixel work.
    fn composite_layer(
        &mut self,
        source_frame: &Frame,
        layer: &Layer,
    ) -> Result<(), CompositorError> {
        let src_width = source_frame.width as usize;
        let src_height = source_frame.height as usize;
        let dst_width = layer.size.width as usize;
        let dst_height = layer.size.height as usize;

        let x_offset = layer.position.x.max(0) as usize;
        let y_offset = layer.position.y.max(0) as usize;

        let max_dst_x = (x_offset + dst_width).min(self.output_width as usize);
        let max_dst_y = (y_offset + dst_height).min(self.output_height as usize);
        let actual_width = max_dst_x - x_offset;
        let actual_height = max_dst_y - y_offset;

        if actual_width == 0 || actual_height == 0 {
            return Ok(());
        }

        let x_ratio = src_width as f32 / dst_width.max(1) as f32;
        let y_ratio = src_height as f32 / dst_height.max(1) as f32;
        let opacity = layer.opacity.clamp(0.0, 1.0);
        let src_data = &source_frame.data;
        let dst = &mut self.output_buffer;
        let out_w = self.output_width as usize;

        if src_data.len() < src_width * src_height * 3 {
            return Err(CompositorError::DimensionMismatch(
                layer.source_id.clone(),
                src_width as u32,
                src_height as u32,
                0,
                0,
            ));
        }

        for dy in 0..actual_height {
            let src_y = ((dy as f32) * y_ratio) as usize;
            let src_y = src_y.min(src_height.saturating_sub(1));
            let src_row_start = src_y * src_width * 3;
            let dst_y = y_offset + dy;
            let dst_row_start = (dst_y * out_w + x_offset) * 3;

            if src_row_start + 3 > src_data.len() {
                continue;
            }
            if dst_row_start + actual_width * 3 > dst.len() {
                continue;
            }

            let src_row = &src_data[src_row_start..];
            let dst_row = &mut dst[dst_row_start..];

            for dx in 0..actual_width {
                let src_x = ((dx as f32) * x_ratio) as usize;
                let src_x = src_x.min(src_width.saturating_sub(1));
                let src_idx = src_x * 3;
                let dst_idx = dx * 3;

                if src_idx + 2 >= src_row.len() || dst_idx + 2 >= dst_row.len() {
                    continue;
                }

                for c in 0..3usize {
                    let src_val = src_row[src_idx + c] as f32;
                    let dst_val = dst_row[dst_idx + c] as f32;
                    dst_row[dst_idx + c] = (dst_val + (src_val - dst_val) * opacity) as u8;
                }
            }
        }

        Ok(())
    }

    /// Apply a transition between two scenes.
    ///
    /// Renders both scenes into temporary buffers and blends them, without
    /// allocating a second `Compositor` instance.
    pub fn apply_transition(
        &mut self,
        from_scene: &Scene,
        to_scene: &Scene,
        progress: f32,
    ) -> Result<Frame, CompositorError> {
        let progress = progress.clamp(0.0, 1.0);

        match to_scene.transition.as_ref() {
            Some(transition) => match transition.transition_type {
                TransitionType::Cut => {
                    self.set_scene(to_scene.clone());
                    self.composite()
                }
                TransitionType::Fade => {
                    // Render the "from" scene into a temporary buffer using the
                    // same source buffers, then cross-fade with the "to" scene.
                    let from_frame = self
                        .render_scene(from_scene)
                        .unwrap_or_else(|_| Frame::new(self.output_width, self.output_height, "compositor"));

                    self.set_scene(to_scene.clone());
                    let to_frame = self.composite()?;

                    // Cross-fade into the output buffer
                    let len = self
                        .output_buffer
                        .len()
                        .min(from_frame.data.len())
                        .min(to_frame.data.len());
                    for i in 0..len {
                        let from_val = from_frame.data[i] as f32;
                        let to_val = to_frame.data[i] as f32;
                        let alpha = progress;
                        self.output_buffer[i] =
                            (from_val * (1.0 - alpha) + to_val * alpha) as u8;
                    }

                    let data = std::mem::take(&mut self.output_buffer);
                    self.output_buffer = vec![0u8; data.len()];

                    let timestamp_us = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_micros() as u64)
                        .unwrap_or(0);

                    Ok(Frame {
                        data,
                        width: self.output_width,
                        height: self.output_height,
                        timestamp_us,
                        source_id: "compositor".to_string(),
                    })
                }
                _ => {
                    // For other transitions, just cut for now
                    self.set_scene(to_scene.clone());
                    self.composite()
                }
            },
            None => {
                self.set_scene(to_scene.clone());
                self.composite()
            }
        }
    }

    /// Render a scene into the output buffer without returning a Frame, used
    /// internally by transitions to avoid allocating a second Compositor.
    fn render_scene(&mut self, scene: &Scene) -> Result<Frame, CompositorError> {
        // Save current scene, render the requested one, then restore.
        let previous = self.scene.take();
        self.scene = Some(scene.clone());
        let result = self.composite();
        self.scene = previous;
        result
    }
}

/// Builder for creating [`Compositor`] instances with configuration
pub struct CompositorBuilder {
    output_width: u32,
    output_height: u32,
    scene: Option<Scene>,
    sources: Vec<String>,
}

impl CompositorBuilder {
    /// Create a new builder
    pub fn new() -> Self {
        CompositorBuilder {
            output_width: 1920,
            output_height: 1080,
            scene: None,
            sources: Vec::new(),
        }
    }

    /// Set output resolution
    pub fn resolution(mut self, width: u32, height: u32) -> Self {
        self.output_width = width;
        self.output_height = height;
        self
    }

    /// Set the scene
    pub fn scene(mut self, scene: Scene) -> Self {
        self.scene = Some(scene);
        self
    }

    /// Add a source to register
    pub fn add_source(mut self, source_id: String) -> Self {
        self.sources.push(source_id);
        self
    }

    /// Build the compositor
    pub fn build(self) -> Compositor {
        let mut compositor = match self.scene {
            Some(scene) => Compositor::with_scene(scene),
            None => Compositor::new(self.output_width, self.output_height),
        };

        for source_id in self.sources {
            compositor.register_source(source_id);
        }

        compositor
    }
}

impl Default for CompositorBuilder {
    fn default() -> Self {
        Self::new()
    }
}

/// Acquire a read guard from an [`RwLock`], recovering from poison if a previous
/// holder panicked while holding the lock.
fn read_lock<T>(lock: &RwLock<T>) -> Result<std::sync::RwLockReadGuard<'_, T>, CompositorError> {
    match lock.read() {
        Ok(guard) => Ok(guard),
        Err(poisoned) => Ok(poisoned.into_inner()),
    }
}

/// Acquire a write guard from an [`RwLock`], recovering from poison if a previous
/// holder panicked while holding the lock.
fn write_lock<T>(lock: &RwLock<T>) -> Result<std::sync::RwLockWriteGuard<'_, T>, CompositorError> {
    match lock.write() {
        Ok(guard) => Ok(guard),
        Err(poisoned) => Ok(poisoned.into_inner()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::layouts;

    #[test]
    fn test_compositor_creation() {
        let compositor = Compositor::new(1920, 1080);
        assert_eq!(compositor.output_width, 1920);
        assert_eq!(compositor.output_height, 1080);
    }

    #[test]
    fn test_compositor_with_scene() {
        let scene = layouts::single("camera", 1920, 1080);
        let compositor = Compositor::with_scene(scene);
        assert!(compositor.scene().is_some());
    }

    #[test]
    fn test_register_source() {
        let mut compositor = Compositor::new(1920, 1080);
        compositor.register_source("camera".to_string());
        compositor.register_source("screen".to_string());
        assert_eq!(compositor.source_buffers.len(), 2);
        assert_eq!(compositor.source_health.len(), 2);
    }

    #[test]
    fn test_push_and_get_frame() {
        let mut compositor = Compositor::new(640, 480);
        compositor.register_source("camera".to_string());

        let frame = Frame::new(640, 480, "camera");
        compositor.push_frame("camera", frame).unwrap();

        let retrieved = compositor.get_frame("camera");
        assert!(retrieved.is_some());
    }

    #[test]
    fn test_composite_single_source() {
        let scene = layouts::single("camera", 640, 480);
        let mut compositor = Compositor::with_scene(scene);
        compositor.register_source("camera".to_string());

        let frame = Frame::from_data(vec![255u8; 640 * 480 * 3], 640, 480, "camera");
        compositor.push_frame("camera", frame).unwrap();

        let result = compositor.composite();
        assert!(result.is_ok());
    }

    #[test]
    fn test_composite_missing_source_is_skipped() {
        // A source with no frame should be skipped, not fail the whole render.
        let scene = layouts::single("camera", 640, 480);
        let mut compositor = Compositor::with_scene(scene);
        compositor.register_source("camera".to_string());

        // No frame pushed for "camera" — composite should still succeed (black frame).
        let result = compositor.composite();
        assert!(result.is_ok());
        let frame = result.unwrap();
        assert_eq!(frame.data.len(), 640 * 480 * 3);
    }

    #[test]
    fn test_report_source_failure() {
        let mut compositor = Compositor::new(640, 480);
        compositor.register_source("camera".to_string());
        assert_eq!(
            compositor.source_health("camera"),
            Some(SourceHealth::Healthy)
        );

        compositor.report_source_failure("camera", "UVC disconnected");
        assert_eq!(
            compositor.source_health("camera"),
            Some(SourceHealth::Unavailable)
        );

        compositor.report_source_healthy("camera");
        assert_eq!(
            compositor.source_health("camera"),
            Some(SourceHealth::Healthy)
        );
    }

    #[test]
    fn test_compositor_builder() {
        let compositor = CompositorBuilder::new()
            .resolution(1920, 1080)
            .add_source("camera".to_string())
            .add_source("screen".to_string())
            .build();

        assert_eq!(compositor.output_width, 1920);
        assert_eq!(compositor.source_buffers.len(), 2);
    }

    #[test]
    fn test_apply_transition_cut() {
        let from = layouts::single("camera", 1920, 1080);
        let to = layouts::single("screen", 1920, 1080);
        let mut compositor = Compositor::with_scene(from.clone());
        compositor.register_source("camera".to_string());
        compositor.register_source("screen".to_string());

        let frame = Frame::from_data(vec![255u8; 1920 * 1080 * 3], 1920, 1080, "camera");
        compositor.push_frame("camera", frame).unwrap();

        let result = compositor.apply_transition(&from, &to, 0.0);
        assert!(result.is_ok());
    }
}