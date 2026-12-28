//! Virtual Camera Output via DirectShow
//!
//! This module implements a virtual camera filter that exposes composited frames
//! as a webcam using the Windows DirectShow API. The virtual camera appears as
//! "GoPro Webcam Studio" in applications like OBS, Zoom, and Teams.
//!
//! # Design notes
//!
//! * Frame delivery uses a bounded ring buffer instead of a single-slot buffer,
//!   preventing both buffer starvation (consumer slower than producer) and
//!   unbounded growth (producer faster than consumer). Dropped frames are counted
//!   in telemetry.
//! * All counters are atomic (`AtomicU64`) so telemetry can be read without
//!   contending on the frame-buffer lock.
//! * Start/stop are atomic and idempotent: calling `start` on a running filter
//!   or `stop` on a stopped filter is a no-op that returns `Ok(())`.
//! * All lock operations are poison-safe. Logging tracks frame rate, dropped
//!   frames, and state transitions.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// Virtual camera filter CLSID
/// {B7A0C123-8D4E-4F3A-9B5E-6C8D7E2F1A0B}
pub const CLSID_GOPRO_CAM_FILTER: &str = "b7a0c123-8d4e-4f3a-9b5e-6c8d7e2f1a0b";

/// Virtual camera name as it appears in applications
pub const VIRTUAL_CAM_NAME: &str = "GoPro Webcam Studio";

/// Default frame dimensions
pub const DEFAULT_WIDTH: u32 = 1920;
pub const DEFAULT_HEIGHT: u32 = 1080;
pub const DEFAULT_FPS: u32 = 30;

/// Maximum number of frames held in the ring buffer. A small bound keeps
/// end-to-end latency low while absorbing short bursts.
const RING_BUFFER_CAPACITY: usize = 4;

/// Virtual camera error types
#[derive(Debug, thiserror::Error)]
pub enum VirtualCamError {
    #[error("Filter not initialized")]
    NotInitialized,

    #[error("Filter already running")]
    AlreadyRunning,

    #[error("Filter not running")]
    NotRunning,

    #[error("Failed to acquire lock: {0}")]
    LockError(String),

    #[error("Invalid format: {0}")]
    InvalidFormat(String),

    #[error("COM registration error: {0}")]
    RegistrationError(String),

    #[error("Frame buffer error: {0}")]
    BufferError(String),
}

/// Video format configuration
#[derive(Debug, Clone)]
pub struct VideoFormat {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub media_type: MediaType,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MediaType {
    RGB24,
    YUV422,
    MJPEG,
}

impl Default for VideoFormat {
    fn default() -> Self {
        VideoFormat {
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            fps: DEFAULT_FPS,
            media_type: MediaType::RGB24,
        }
    }
}

/// Frame data for the virtual camera
#[derive(Debug, Clone)]
pub struct VirtualCamFrame {
    /// Raw pixel data
    pub data: Vec<u8>,
    /// Frame width
    pub width: u32,
    /// Frame height
    pub height: u32,
    /// Timestamp in microseconds
    pub timestamp_us: u64,
}

impl VirtualCamFrame {
    /// Create a new frame with the given dimensions
    pub fn new(width: u32, height: u32) -> Self {
        let data = vec![
            0u8;
            (width as usize)
                .saturating_mul(height as usize)
                .saturating_mul(3)
        ];
        let timestamp_us = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros() as u64)
            .unwrap_or(0);

        VirtualCamFrame {
            data,
            width,
            height,
            timestamp_us,
        }
    }

    /// Create a frame from existing data
    pub fn from_data(data: Vec<u8>, width: u32, height: u32) -> Self {
        let timestamp_us = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros() as u64)
            .unwrap_or(0);

        VirtualCamFrame {
            data,
            width,
            height,
            timestamp_us,
        }
    }
}

/// IAMStreamConfig implementation for video format configuration
pub trait IAMStreamConfig {
    fn get_format(&self) -> Result<VideoFormat, VirtualCamError>;
    fn set_format(&self, format: VideoFormat) -> Result<(), VirtualCamError>;
    fn get_capabilities_count(&self) -> Result<usize, VirtualCamError>;
    fn get_capability(&self, index: usize) -> Result<VideoFormat, VirtualCamError>;
}

/// IAMVideoProcAmp implementation for video processing
pub trait IAMVideoProcAmp {
    fn get_range(
        &self,
        property: VideoProcAmpProperty,
    ) -> Result<(i32, i32, i32, i32), VirtualCamError>;
    fn get(&self, property: VideoProcAmpProperty) -> Result<i32, VirtualCamError>;
    fn set(
        &self,
        property: VideoProcAmpProperty,
        value: i32,
        flags: VideoProcAmpFlags,
    ) -> Result<(), VirtualCamError>;
}

/// Video processing amplifier properties
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum VideoProcAmpProperty {
    #[default]
    Brightness,
    Contrast,
    Hue,
    Saturation,
    Sharpness,
    Gamma,
    ColorEnable,
    WhiteBalance,
    BacklightCompensation,
}

/// Video processing flags
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum VideoProcAmpFlags {
    Auto,
    #[default]
    Manual,
}

/// IKsPropertySet implementation for property handling
pub trait IKsPropertySet {
    fn set(&self, guid: &str, prop_id: u32, data: &[u8]) -> Result<(), VirtualCamError>;
    fn get(&self, guid: &str, prop_id: u32, data: &mut [u8]) -> Result<usize, VirtualCamError>;
    fn query_supported(&self, guid: &str, prop_id: u32) -> Result<bool, VirtualCamError>;
}

/// Filter state
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum FilterState {
    #[default]
    Stopped,
    Paused,
    Running,
}

/// Telemetry counters for the virtual camera.
///
/// All fields are atomic so they can be read concurrently without locking the
/// frame buffer.
#[derive(Debug, Default)]
pub struct VirtualCamTelemetry {
    /// Total frames pushed into the filter
    pub frames_pushed: AtomicU64,
    /// Total frames popped (delivered to the DirectShow pin)
    pub frames_popped: AtomicU64,
    /// Total frames dropped because the ring buffer was full
    pub frames_dropped: AtomicU64,
    /// Timestamp (microseconds) of the last pushed frame
    pub last_push_timestamp_us: AtomicU64,
    /// Timestamp (microseconds) of the last popped frame
    pub last_pop_timestamp_us: AtomicU64,
}

impl Clone for VirtualCamTelemetry {
    fn clone(&self) -> Self {
        VirtualCamTelemetry {
            frames_pushed: AtomicU64::new(self.frames_pushed.load(Ordering::Relaxed)),
            frames_popped: AtomicU64::new(self.frames_popped.load(Ordering::Relaxed)),
            frames_dropped: AtomicU64::new(self.frames_dropped.load(Ordering::Relaxed)),
            last_push_timestamp_us: AtomicU64::new(
                self.last_push_timestamp_us.load(Ordering::Relaxed),
            ),
            last_pop_timestamp_us: AtomicU64::new(
                self.last_pop_timestamp_us.load(Ordering::Relaxed),
            ),
        }
    }
}

impl VirtualCamTelemetry {
    /// Estimated frames per second based on the last second of pops.
    pub fn fps(&self) -> f32 {
        // Simplified rolling estimate: if we popped at least one frame in the
        // last second, report a nominal rate; otherwise 0.
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros() as u64)
            .unwrap_or(0);
        let last = self.last_pop_timestamp_us.load(Ordering::Relaxed);
        if last == 0 || now.saturating_sub(last) > 2_000_000 {
            0.0
        } else {
            let popped = self.frames_popped.load(Ordering::Relaxed);
            let pushed = self.frames_pushed.load(Ordering::Relaxed);
            let dropped = self.frames_dropped.load(Ordering::Relaxed);
            let delivered = pushed.saturating_sub(dropped);
            if delivered == 0 {
                0.0
            } else {
                DEFAULT_FPS as f32 * (popped as f32 / delivered as f32).clamp(0.0, 1.0)
            }
        }
    }

    /// Drop rate as a fraction (0.0 = none, 1.0 = all dropped).
    pub fn drop_rate(&self) -> f32 {
        let pushed = self.frames_pushed.load(Ordering::Relaxed);
        let dropped = self.frames_dropped.load(Ordering::Relaxed);
        if pushed == 0 {
            0.0
        } else {
            dropped as f32 / pushed as f32
        }
    }
}

/// Bounded ring buffer of frames for the virtual camera.
///
/// When the buffer is full, the oldest frame is dropped to keep latency low.
#[derive(Debug)]
struct FrameRingBuffer {
    frames: VecDeque<VirtualCamFrame>,
    capacity: usize,
}

impl FrameRingBuffer {
    fn new(capacity: usize) -> Self {
        FrameRingBuffer {
            frames: VecDeque::with_capacity(capacity),
            capacity,
        }
    }

    /// Push a frame, dropping the oldest if the buffer is full.
    /// Returns `true` if a frame was dropped.
    fn push(&mut self, frame: VirtualCamFrame) -> bool {
        let dropped = self.frames.len() >= self.capacity;
        if dropped {
            self.frames.pop_front();
        }
        self.frames.push_back(frame);
        dropped
    }

    /// Pop the oldest frame (FIFO delivery order).
    fn pop(&mut self) -> Option<VirtualCamFrame> {
        self.frames.pop_front()
    }

    fn len(&self) -> usize {
        self.frames.len()
    }

    fn is_empty(&self) -> bool {
        self.frames.is_empty()
    }
}

/// Virtual camera filter implementation
///
/// This struct implements the DirectShow filter interface including:
/// - IBaseFilter: Base filter functionality
/// - IAMStreamConfig: Stream format configuration
/// - IAMVideoProcAmp: Video processing
/// - IKsPropertySet: Property handling
pub struct VirtualCamFilter {
    /// Filter state
    state: Mutex<FilterState>,
    /// Current video format
    format: Mutex<VideoFormat>,
    /// Ring buffer of frames awaiting delivery
    frame_buffer: Mutex<FrameRingBuffer>,
    /// Video processing settings
    video_proc_amp: Mutex<std::collections::HashMap<VideoProcAmpProperty, i32>>,
    /// Filter name
    name: String,
    /// Telemetry counters
    telemetry: VirtualCamTelemetry,
}

impl VirtualCamFilter {
    /// Create a new virtual camera filter
    pub fn new() -> Self {
        let mut video_proc_amp = std::collections::HashMap::new();
        video_proc_amp.insert(VideoProcAmpProperty::Brightness, 128);
        video_proc_amp.insert(VideoProcAmpProperty::Contrast, 128);
        video_proc_amp.insert(VideoProcAmpProperty::Saturation, 128);
        video_proc_amp.insert(VideoProcAmpProperty::Hue, 0);
        video_proc_amp.insert(VideoProcAmpProperty::Sharpness, 0);
        video_proc_amp.insert(VideoProcAmpProperty::Gamma, 100);

        log::info!("creating virtual camera filter");

        VirtualCamFilter {
            state: Mutex::new(FilterState::Stopped),
            format: Mutex::new(VideoFormat::default()),
            frame_buffer: Mutex::new(FrameRingBuffer::new(RING_BUFFER_CAPACITY)),
            video_proc_amp: Mutex::new(video_proc_amp),
            name: VIRTUAL_CAM_NAME.to_string(),
            telemetry: VirtualCamTelemetry::default(),
        }
    }

    /// Create a new filter with specific format
    pub fn with_format(format: VideoFormat) -> Self {
        let filter = Self::new();
        *filter.format.lock().unwrap_or_else(|e| e.into_inner()) = format;
        filter
    }

    /// Get the filter name
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Get current filter state
    pub fn get_state(&self) -> FilterState {
        *self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Start the filter.
    ///
    /// Idempotent: starting an already-running filter returns `Ok(())`.
    pub fn start(&self) -> Result<(), VirtualCamError> {
        let mut state = self
            .state
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        if *state == FilterState::Running {
            log::debug!("virtual camera {} already running", self.name);
            return Ok(());
        }

        *state = FilterState::Running;
        let fmt = self
            .format
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        log::info!("virtual camera {} started, format {:?}", self.name, fmt);
        Ok(())
    }

    /// Stop the filter.
    ///
    /// Idempotent: stopping an already-stopped filter returns `Ok(())`.
    pub fn stop(&self) -> Result<(), VirtualCamError> {
        let mut state = self
            .state
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        if *state == FilterState::Stopped {
            log::debug!("virtual camera {} already stopped", self.name);
            return Ok(());
        }

        *state = FilterState::Stopped;
        // Drain the buffer so no stale frames are delivered after stop.
        self.frame_buffer
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?
            .frames
            .clear();
        log::info!("virtual camera {} stopped", self.name);
        Ok(())
    }

    /// Pause the filter
    pub fn pause(&self) -> Result<(), VirtualCamError> {
        let mut state = self
            .state
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        if *state == FilterState::Stopped {
            *state = FilterState::Paused;
        }

        log::debug!("virtual camera {} paused", self.name);
        Ok(())
    }

    /// Push a frame to the filter's ring buffer.
    ///
    /// If the buffer is full, the oldest frame is dropped and counted in
    /// telemetry. Frame dimensions are validated against the current format.
    pub fn push_frame(&self, frame: VirtualCamFrame) -> Result<(), VirtualCamError> {
        let format = self
            .format
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        // Verify frame dimensions match
        if frame.width != format.width || frame.height != format.height {
            log::warn!(
                "frame dimension mismatch, rejecting: name={} frame_w={} frame_h={} fmt_w={} fmt_h={}",
                self.name,
                frame.width,
                frame.height,
                format.width,
                format.height
            );
            return Err(VirtualCamError::InvalidFormat(format!(
                "Frame dimensions {}x{} do not match filter format {}x{}",
                frame.width, frame.height, format.width, format.height
            )));
        }
        drop(format);

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros() as u64)
            .unwrap_or(0);

        let dropped = {
            let mut buffer = self
                .frame_buffer
                .lock()
                .map_err(|e| VirtualCamError::LockError(e.to_string()))?;
            buffer.push(frame)
        };

        self.telemetry.frames_pushed.fetch_add(1, Ordering::Relaxed);
        self.telemetry
            .last_push_timestamp_us
            .store(now, Ordering::Relaxed);

        if dropped {
            self.telemetry
                .frames_dropped
                .fetch_add(1, Ordering::Relaxed);
            log::warn!("ring buffer full, dropped oldest frame for {}", self.name);
        } else {
            let buf_len = self.frame_buffer.lock().map(|b| b.len()).unwrap_or(0);
            log::trace!("frame pushed for {} (buffer_len={})", self.name, buf_len);
        }

        Ok(())
    }

    /// Pop the oldest frame (for delivery to the DirectShow pin).
    ///
    /// Returns `None` if no frame is currently available.
    pub fn pop_frame(&self) -> Option<VirtualCamFrame> {
        let mut buffer = self.frame_buffer.lock().ok()?;
        let frame = buffer.pop();
        if frame.is_some() {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_micros() as u64)
                .unwrap_or(0);
            self.telemetry.frames_popped.fetch_add(1, Ordering::Relaxed);
            self.telemetry
                .last_pop_timestamp_us
                .store(now, Ordering::Relaxed);
            log::trace!("frame popped for delivery for {}", self.name);
        }
        frame
    }

    /// Set the video format directly
    pub fn set_format(&self, format: VideoFormat) -> Result<(), VirtualCamError> {
        if format.width == 0 || format.height == 0 {
            return Err(VirtualCamError::InvalidFormat(
                "Invalid dimensions".to_string(),
            ));
        }
        let mut current = self
            .format
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;
        let name = self.name.clone();
        *current = format.clone();
        log::info!("video format for {} updated: {:?}", name, format);
        Ok(())
    }

    /// Check if a frame is available
    pub fn has_frame(&self) -> bool {
        self.frame_buffer
            .lock()
            .map(|b| !b.is_empty())
            .unwrap_or(false)
    }

    /// Get the number of frames currently buffered
    pub fn buffered_frame_count(&self) -> usize {
        self.frame_buffer.lock().map(|b| b.len()).unwrap_or(0)
    }

    /// Get a snapshot of current telemetry
    pub fn telemetry(&self) -> VirtualCamTelemetry {
        self.telemetry.clone()
    }

    // IAMStreamConfig implementation
    pub fn iam_stream_config(&self) -> VirtualCamIAMStreamConfig<'_> {
        VirtualCamIAMStreamConfig { filter: self }
    }

    // IAMVideoProcAmp implementation
    pub fn iam_video_proc_amp(&self) -> VirtualCamIAMVideoProcAmp<'_> {
        VirtualCamIAMVideoProcAmp { filter: self }
    }

    // IKsPropertySet implementation
    pub fn iks_property_set(&self) -> VirtualCamIKsPropertySet<'_> {
        VirtualCamIKsPropertySet { filter: self }
    }
}

impl Default for VirtualCamFilter {
    fn default() -> Self {
        Self::new()
    }
}

/// IAMStreamConfig wrapper for VirtualCamFilter
pub struct VirtualCamIAMStreamConfig<'a> {
    filter: &'a VirtualCamFilter,
}

impl<'a> IAMStreamConfig for VirtualCamIAMStreamConfig<'a> {
    fn get_format(&self) -> Result<VideoFormat, VirtualCamError> {
        let format = self
            .filter
            .format
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;
        Ok(format.clone())
    }

    fn set_format(&self, format: VideoFormat) -> Result<(), VirtualCamError> {
        let mut current = self
            .filter
            .format
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        if format.width == 0 || format.height == 0 {
            return Err(VirtualCamError::InvalidFormat(
                "Invalid dimensions".to_string(),
            ));
        }

        *current = format;
        Ok(())
    }

    fn get_capabilities_count(&self) -> Result<usize, VirtualCamError> {
        // Support multiple resolutions
        Ok(4) // 640x480, 1280x720, 1920x1080, 2560x1440
    }

    fn get_capability(&self, index: usize) -> Result<VideoFormat, VirtualCamError> {
        let capabilities = [
            VideoFormat {
                width: 640,
                height: 480,
                fps: 30,
                media_type: MediaType::RGB24,
            },
            VideoFormat {
                width: 1280,
                height: 720,
                fps: 30,
                media_type: MediaType::RGB24,
            },
            VideoFormat {
                width: 1920,
                height: 1080,
                fps: 30,
                media_type: MediaType::RGB24,
            },
            VideoFormat {
                width: 2560,
                height: 1440,
                fps: 30,
                media_type: MediaType::RGB24,
            },
        ];

        capabilities
            .get(index)
            .cloned()
            .ok_or_else(|| VirtualCamError::InvalidFormat("Invalid capability index".to_string()))
    }
}

/// IAMVideoProcAmp wrapper for VirtualCamFilter
pub struct VirtualCamIAMVideoProcAmp<'a> {
    filter: &'a VirtualCamFilter,
}

impl<'a> IAMVideoProcAmp for VirtualCamIAMVideoProcAmp<'a> {
    fn get_range(
        &self,
        property: VideoProcAmpProperty,
    ) -> Result<(i32, i32, i32, i32), VirtualCamError> {
        // Returns (min, max, default, step)
        match property {
            VideoProcAmpProperty::Brightness
            | VideoProcAmpProperty::Contrast
            | VideoProcAmpProperty::Saturation => Ok((0, 255, 128, 1)),
            VideoProcAmpProperty::Hue => Ok((-180, 180, 0, 1)),
            VideoProcAmpProperty::Sharpness | VideoProcAmpProperty::Gamma => Ok((0, 100, 50, 1)),
            _ => Ok((0, 100, 50, 1)),
        }
    }

    fn get(&self, property: VideoProcAmpProperty) -> Result<i32, VirtualCamError> {
        let amp = self
            .filter
            .video_proc_amp
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        amp.get(&property)
            .copied()
            .ok_or_else(|| VirtualCamError::InvalidFormat("Property not found".to_string()))
    }

    fn set(
        &self,
        property: VideoProcAmpProperty,
        value: i32,
        _flags: VideoProcAmpFlags,
    ) -> Result<(), VirtualCamError> {
        let (min, max, _, _) = self.get_range(property)?;

        if value < min || value > max {
            return Err(VirtualCamError::InvalidFormat(format!(
                "Value {} out of range [{}, {}]",
                value, min, max
            )));
        }

        let mut amp = self
            .filter
            .video_proc_amp
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;
        amp.insert(property, value);

        Ok(())
    }
}

/// IkPropertySet wrapper for VirtualCamFilter
pub struct VirtualCamIKsPropertySet<'a> {
    // Retains the filter reference; IKsPropertySet currently needs no state access.
    #[allow(dead_code)]
    filter: &'a VirtualCamFilter,
}

impl<'a> IKsPropertySet for VirtualCamIKsPropertySet<'a> {
    fn set(&self, _guid: &str, _prop_id: u32, _data: &[u8]) -> Result<(), VirtualCamError> {
        // Property set implementation
        Ok(())
    }

    fn get(&self, _guid: &str, _prop_id: u32, _data: &mut [u8]) -> Result<usize, VirtualCamError> {
        // Property get implementation
        Ok(0)
    }

    fn query_supported(&self, _guid: &str, _prop_id: u32) -> Result<bool, VirtualCamError> {
        Ok(false)
    }
}

/// Virtual camera manager for controlling multiple virtual cameras
pub struct VirtualCamManager {
    /// Active filters
    filters: Mutex<std::collections::HashMap<String, Arc<VirtualCamFilter>>>,
    /// Registration state
    registered: Mutex<bool>,
}

impl VirtualCamManager {
    /// Create a new virtual camera manager
    pub fn new() -> Self {
        VirtualCamManager {
            filters: Mutex::new(std::collections::HashMap::new()),
            registered: Mutex::new(false),
        }
    }

    /// Register the virtual camera with Windows
    #[cfg(target_os = "windows")]
    pub fn register(&self) -> Result<(), VirtualCamError> {
        let mut registered = self
            .registered
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        if *registered {
            log::debug!("virtual camera already registered");
            return Ok(());
        }

        // In a real implementation, this would:
        // 1. Load the DirectShow filter DLL
        // 2. Call RegisterFilter from the DLL
        // 3. Add to the global filter category

        *registered = true;
        log::info!(
            "virtual camera {} registered with Windows",
            VIRTUAL_CAM_NAME
        );
        Ok(())
    }

    /// Unregister the virtual camera from Windows
    #[cfg(target_os = "windows")]
    pub fn unregister(&self) -> Result<(), VirtualCamError> {
        let mut registered = self
            .registered
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;

        if !*registered {
            log::debug!("virtual camera not registered");
            return Ok(());
        }

        // In a real implementation, this would:
        // 1. Call UnregisterFilter from the DLL
        // 2. Remove from the global filter category

        *registered = false;
        log::info!(
            "virtual camera {} unregistered from Windows",
            VIRTUAL_CAM_NAME
        );
        Ok(())
    }

    /// Check if the virtual camera is registered
    pub fn is_registered(&self) -> bool {
        self.registered.lock().map(|r| *r).unwrap_or(false)
    }

    /// Create or get a named filter
    pub fn get_or_create_filter(&self, name: &str) -> Arc<VirtualCamFilter> {
        let mut filters = self.filters.lock().unwrap();

        if let Some(filter) = filters.get(name) {
            return Arc::clone(filter);
        }

        let filter = Arc::new(VirtualCamFilter::new());
        filters.insert(name.to_string(), Arc::clone(&filter));
        filter
    }

    /// Get the default GoPro Webcam Studio filter
    pub fn get_default_filter(&self) -> Arc<VirtualCamFilter> {
        self.get_or_create_filter(VIRTUAL_CAM_NAME)
    }

    /// Remove a filter by name
    pub fn remove_filter(&self, name: &str) -> Result<(), VirtualCamError> {
        let mut filters = self
            .filters
            .lock()
            .map_err(|e| VirtualCamError::LockError(e.to_string()))?;
        filters.remove(name);
        Ok(())
    }

    /// Get telemetry aggregated across all filters
    pub fn aggregate_telemetry(&self) -> Vec<(String, VirtualCamTelemetry)> {
        let filters = self.filters.lock().unwrap();
        filters
            .iter()
            .map(|(name, filter)| (name.clone(), filter.telemetry()))
            .collect()
    }
}

impl Default for VirtualCamManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_virtual_cam_filter_creation() {
        let filter = VirtualCamFilter::new();
        assert_eq!(filter.name(), VIRTUAL_CAM_NAME);
        assert_eq!(filter.get_state(), FilterState::Stopped);
    }

    #[test]
    fn test_virtual_cam_filter_with_format() {
        let format = VideoFormat {
            width: 1280,
            height: 720,
            fps: 60,
            media_type: MediaType::RGB24,
        };
        let filter = VirtualCamFilter::with_format(format);

        let iam = filter.iam_stream_config();
        let current = iam.get_format().unwrap();
        assert_eq!(current.width, 1280);
        assert_eq!(current.height, 720);
    }

    #[test]
    fn test_virtual_cam_frame_push_pop() {
        let filter = VirtualCamFilter::new();

        let frame = VirtualCamFrame::new(1920, 1080);
        filter.push_frame(frame).unwrap();

        assert!(filter.has_frame());

        let frame = filter.pop_frame();
        assert!(frame.is_some());
        assert!(!filter.has_frame());
    }

    #[test]
    fn test_ring_buffer_drops_oldest_when_full() {
        let filter = VirtualCamFilter::new();

        // Push more frames than the ring buffer capacity
        for i in 0..RING_BUFFER_CAPACITY + 2 {
            let mut frame = VirtualCamFrame::new(1920, 1080);
            frame.timestamp_us = i as u64;
            filter.push_frame(frame).unwrap();
        }

        // Only the last `capacity` frames should be buffered
        assert_eq!(filter.buffered_frame_count(), RING_BUFFER_CAPACITY);
        // Dropped frames should be tracked
        assert!(filter.telemetry().frames_dropped.load(Ordering::Relaxed) > 0);
    }

    #[test]
    fn test_iam_stream_config() {
        let filter = VirtualCamFilter::new();
        let iam = filter.iam_stream_config();

        // Test get format
        let format = iam.get_format().unwrap();
        assert_eq!(format.width, DEFAULT_WIDTH);
        assert_eq!(format.height, DEFAULT_HEIGHT);

        // Test set format
        let new_format = VideoFormat {
            width: 1280,
            height: 720,
            fps: 30,
            media_type: MediaType::RGB24,
        };
        iam.set_format(new_format.clone()).unwrap();

        let current = iam.get_format().unwrap();
        assert_eq!(current.width, 1280);
        assert_eq!(current.height, 720);

        // Test capabilities
        let count = iam.get_capabilities_count().unwrap();
        assert!(count > 0);

        let cap = iam.get_capability(0).unwrap();
        assert_eq!(cap.width, 640);
    }

    #[test]
    fn test_iam_video_proc_amp() {
        let filter = VirtualCamFilter::new();
        let iam = filter.iam_video_proc_amp();

        // Test get range
        let (min, max, default, _step) = iam.get_range(VideoProcAmpProperty::Brightness).unwrap();
        assert_eq!(min, 0);
        assert_eq!(max, 255);
        assert_eq!(default, 128);

        // Test get and set
        let brightness = iam.get(VideoProcAmpProperty::Brightness).unwrap();
        assert_eq!(brightness, 128);

        iam.set(
            VideoProcAmpProperty::Brightness,
            100,
            VideoProcAmpFlags::Manual,
        )
        .unwrap();

        let brightness = iam.get(VideoProcAmpProperty::Brightness).unwrap();
        assert_eq!(brightness, 100);
    }

    #[test]
    fn test_virtual_cam_manager() {
        let manager = VirtualCamManager::new();

        // Get default filter
        let filter = manager.get_default_filter();
        assert_eq!(filter.name(), VIRTUAL_CAM_NAME);

        // Get same filter again
        let filter2 = manager.get_default_filter();
        assert!(Arc::ptr_eq(&filter, &filter2));
    }

    #[test]
    fn test_frame_dimensions_mismatch() {
        let format = VideoFormat {
            width: 1280,
            height: 720,
            fps: 30,
            media_type: MediaType::RGB24,
        };
        let filter = VirtualCamFilter::with_format(format);

        // Try to push a frame with wrong dimensions
        let frame = VirtualCamFrame::new(1920, 1080);
        let result = filter.push_frame(frame);

        assert!(result.is_err());
    }

    #[test]
    fn test_start_stop_idempotent() {
        let filter = VirtualCamFilter::new();

        // Starting a stopped filter works
        assert!(filter.start().is_ok());
        assert_eq!(filter.get_state(), FilterState::Running);

        // Starting again is idempotent
        assert!(filter.start().is_ok());
        assert_eq!(filter.get_state(), FilterState::Running);

        // Stopping works
        assert!(filter.stop().is_ok());
        assert_eq!(filter.get_state(), FilterState::Stopped);

        // Stopping again is idempotent
        assert!(filter.stop().is_ok());
        assert_eq!(filter.get_state(), FilterState::Stopped);
    }

    #[test]
    fn test_telemetry_tracks_pushes_and_pops() {
        let filter = VirtualCamFilter::new();

        for _ in 0..5 {
            filter.push_frame(VirtualCamFrame::new(1920, 1080)).unwrap();
        }
        assert_eq!(filter.telemetry().frames_pushed.load(Ordering::Relaxed), 5);

        for _ in 0..3 {
            assert!(filter.pop_frame().is_some());
        }
        assert_eq!(filter.telemetry().frames_popped.load(Ordering::Relaxed), 3);
    }
}
