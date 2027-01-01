//! Prepare imported media for glitch-free playback in the WebView2 preview.
//!
//! Phone and camera `.mov` files are commonly HEVC (H.265), ProRes, 10-bit, or
//! variable-frame-rate — none of which WebView2 decodes reliably, so they show
//! up as frozen frames, stutter, or missing video. This module probes a file
//! with ffprobe and, when it isn't in the WebView2-safe set, transcodes it to a
//! constant-frame-rate H.264/AAC MP4 with FFmpeg. Transcodes are cached by
//! source path + size + mtime, so re-importing a clip is free.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

use crate::ai_agent::FfmpegPaths;

/// What ffprobe told us about one media file.
#[derive(Debug, Clone, Serialize)]
pub struct MediaProbe {
    /// Codec name of the first video stream (e.g. `"h264"`, `"hevc"`, `"prores"`).
    pub video_codec: String,
    /// Pixel format of the video stream (e.g. `"yuv420p"`, `"yuv420p10le"`).
    pub pix_fmt: String,
    /// Codec name of the first audio stream, or `None` when the file has none.
    pub audio_codec: Option<String>,
    /// Container short name (e.g. `"mov,mp4,m4a,3gp,3g2,mj2"`).
    pub container: String,
    /// Nominal ("real base") frame rate as `"num/den"`, e.g. `"30/1"`.
    pub r_frame_rate: String,
    /// Average frame rate as `"num/den"`; differs from `r_frame_rate` on VFR files.
    pub avg_frame_rate: String,
    pub width: u32,
    pub height: u32,
    pub duration_secs: f64,
}

impl MediaProbe {
    /// True when the average and nominal frame rates disagree by more than 2%,
    /// the usual signature of a variable-frame-rate phone/screen recording.
    /// Unparseable or zero rates are treated as constant so safe files are
    /// never forced through a needless transcode.
    pub fn is_vfr(&self) -> bool {
        match (
            parse_rate(&self.r_frame_rate),
            parse_rate(&self.avg_frame_rate),
        ) {
            (Some(r), Some(a)) if r > 0.0 && a > 0.0 => ((a - r).abs() / r) > 0.02,
            _ => false,
        }
    }
}

/// Parse an ffprobe rational like `"24000/1001"` into a frames-per-second float.
/// Returns `None` for a zero denominator or unparseable input.
fn parse_rate(s: &str) -> Option<f64> {
    let (num, den) = s.split_once('/')?;
    let n: f64 = num.trim().parse().ok()?;
    let d: f64 = den.trim().parse().ok()?;
    if d == 0.0 {
        None
    } else {
        Some(n / d)
    }
}

/// Decide whether a file must be transcoded before WebView2 will play it
/// smoothly. Pure, so the decision table is unit-testable without FFmpeg.
///
/// WebView2-safe video is H.264 in 8-bit 4:2:0 (`yuv420p`/`yuvj420p`/`nv12`).
/// WebView2-safe audio is none, AAC, or MP3. The frame rate must be constant.
pub fn needs_transcode(probe: &MediaProbe) -> bool {
    if probe.video_codec != "h264" {
        return true; // hevc, prores, dnxhd, vp9, mpeg4, ...
    }
    if !matches!(probe.pix_fmt.as_str(), "yuv420p" | "yuvj420p" | "nv12") {
        return true; // 10-bit, 4:2:2, 4:4:4, ...
    }
    if let Some(audio) = &probe.audio_codec {
        if !matches!(audio.as_str(), "aac" | "mp3") {
            return true; // opus, flac, pcm, dolby, ...
        }
    }
    if probe.is_vfr() {
        return true; // variable frame rate stutters even when the codec is h264
    }
    false
}

/// Build the FFmpeg argument vector that produces a WebView2-safe MP4. Pure, so
/// the exact command line is unit-testable.
pub fn build_transcode_args(input: &str, output: &str, probe: &MediaProbe) -> Vec<String> {
    let mut args: Vec<String> = Vec::with_capacity(24);
    args.push("-y".into());
    args.push("-i".into());
    args.push(input.into());
    // Video: H.264, 8-bit 4:2:0, fast-but-tidy encode.
    args.push("-c:v".into());
    args.push("libx264".into());
    args.push("-pix_fmt".into());
    args.push("yuv420p".into());
    args.push("-preset".into());
    args.push("veryfast".into());
    args.push("-crf".into());
    args.push("20".into());
    // Normalize variable-frame-rate sources to a constant rate so playback
    // never stalls waiting for irregular timestamps.
    if probe.is_vfr() {
        let fps = parse_rate(&probe.r_frame_rate)
            .filter(|r| *r > 0.0)
            .unwrap_or(30.0);
        args.push("-vsync".into());
        args.push("cfr".into());
        args.push("-r".into());
        args.push(format!("{fps:.6}"));
    }
    // Audio: AAC stereo, the most broadly decodable combination.
    args.push("-c:a".into());
    args.push("aac".into());
    args.push("-b:a".into());
    args.push("160k".into());
    args.push("-ac".into());
    args.push("2".into());
    // Progressive flag so the preview can start before the whole file loads.
    args.push("-movflags".into());
    args.push("+faststart".into());
    args.push(output.into());
    args
}

/// Run ffprobe and pull the stream/format fields we care about.
pub fn probe_media(ff: &FfmpegPaths, path: &str) -> Result<MediaProbe, String> {
    let out = Command::new(&ff.ffprobe)
        .arg("-v")
        .arg("error")
        .arg("-show_streams")
        .arg("-show_format")
        .arg("-print_format")
        .arg("json")
        .arg(path)
        .output()
        .map_err(|e| format!("ffprobe failed to run: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "ffprobe failed for {path}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let json: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("ffprobe JSON parse: {e}"))?;

    let mut video_codec = String::new();
    let mut pix_fmt = String::new();
    let mut audio_codec = None;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut r_frame_rate = String::new();
    let mut avg_frame_rate = String::new();

    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        for st in streams {
            let codec = st.get("codec_name").and_then(|c| c.as_str()).unwrap_or("");
            let stype = st.get("codec_type").and_then(|c| c.as_str()).unwrap_or("");
            if stype == "video" && video_codec.is_empty() {
                video_codec = codec.to_string();
                pix_fmt = st
                    .get("pix_fmt")
                    .and_then(|c| c.as_str())
                    .unwrap_or("")
                    .to_string();
                width = st.get("width").and_then(|c| c.as_u64()).unwrap_or(0) as u32;
                height = st.get("height").and_then(|c| c.as_u64()).unwrap_or(0) as u32;
                r_frame_rate = st
                    .get("r_frame_rate")
                    .and_then(|c| c.as_str())
                    .unwrap_or("0/1")
                    .to_string();
                avg_frame_rate = st
                    .get("avg_frame_rate")
                    .and_then(|c| c.as_str())
                    .unwrap_or("0/1")
                    .to_string();
            }
            if stype == "audio" && audio_codec.is_none() {
                audio_codec = Some(codec.to_string());
            }
        }
    }

    let container = json
        .get("format")
        .and_then(|f| f.get("format_name"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();
    let duration_secs = json
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|d| d.parse::<f64>().ok())
        .unwrap_or(0.0);

    if video_codec.is_empty() {
        return Err(format!("No video stream found in {path}"));
    }

    Ok(MediaProbe {
        video_codec,
        pix_fmt,
        audio_codec,
        container,
        r_frame_rate,
        avg_frame_rate,
        width,
        height,
        duration_secs,
    })
}

/// What the frontend gets back: the path to play plus whether we had to
/// transcode to get there.
#[derive(Debug, Clone, Serialize)]
pub struct PreparedMedia {
    /// Path the preview should load (the original, or the transcoded copy).
    pub path: String,
    /// True when a WebView2-safe transcode was produced.
    pub transcoded: bool,
}

/// Directory for cached transcodes, under the system temp dir.
fn cache_dir() -> PathBuf {
    let dir = std::env::temp_dir().join("studigo-media-prep");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Deterministic FNV-1a hash so a given source (path + size + mtime) always
/// maps to the same cache filename — re-imports reuse the existing transcode.
fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Stable cache path for a source file's transcode.
fn cached_transcode_path(src: &Path) -> Result<PathBuf, String> {
    let meta = std::fs::metadata(src).map_err(|e| format!("cannot stat {}: {e}", src.display()))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let key = format!("{}|{}|{}", src.display(), meta.len(), mtime);
    let hash = fnv1a(key.as_bytes());
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("clip");
    let safe_stem: String = stem
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    Ok(cache_dir().join(format!("{safe_stem}-{hash:016x}.mp4")))
}

/// Run FFmpeg to produce the safe transcode.
fn transcode(ff: &FfmpegPaths, probe: &MediaProbe, input: &str, out: &Path) -> Result<(), String> {
    let args = build_transcode_args(input, &out.to_string_lossy(), probe);
    let status = Command::new(&ff.ffmpeg)
        .args(&args)
        .status()
        .map_err(|e| format!("ffmpeg failed to run: {e}"))?;
    if !status.success() {
        return Err(format!("ffmpeg transcode failed for {input}"));
    }
    Ok(())
}

/// Probe `path`; transcode to a WebView2-safe MP4 (cached) when needed. Returns
/// the path the preview should load. Already-safe files pass through untouched.
pub fn prepare_media(path: &str) -> Result<PreparedMedia, String> {
    let src = Path::new(path);
    if !src.exists() {
        return Err(format!("File not found: {path}"));
    }
    let ff = FfmpegPaths::discover().map_err(|e| e.to_string())?;
    let probe = probe_media(&ff, path)?;
    if !needs_transcode(&probe) {
        return Ok(PreparedMedia {
            path: path.to_string(),
            transcoded: false,
        });
    }
    let out = cached_transcode_path(src)?;
    // Reuse a previous transcode for this exact source when we already made one.
    let cached = out.exists() && out.metadata().map(|m| m.len() > 0).unwrap_or(false);
    if !cached {
        transcode(&ff, &probe, path, &out)?;
    }
    Ok(PreparedMedia {
        path: out.to_string_lossy().into_owned(),
        transcoded: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe(
        video_codec: &str,
        pix_fmt: &str,
        audio: Option<&str>,
        r: &str,
        avg: &str,
    ) -> MediaProbe {
        MediaProbe {
            video_codec: video_codec.into(),
            pix_fmt: pix_fmt.into(),
            audio_codec: audio.map(Into::into),
            container: "mov,mp4,m4a,3gp,3g2,mj2".into(),
            r_frame_rate: r.into(),
            avg_frame_rate: avg.into(),
            width: 1920,
            height: 1080,
            duration_secs: 5.0,
        }
    }

    #[test]
    fn safe_h264_passes_through() {
        let p = probe("h264", "yuv420p", Some("aac"), "30/1", "30/1");
        assert!(!needs_transcode(&p));
    }

    #[test]
    fn safe_h264_without_audio_passes_through() {
        let p = probe("h264", "yuv420p", None, "30/1", "30/1");
        assert!(!needs_transcode(&p));
    }

    #[test]
    fn hevc_is_transcoded() {
        let p = probe("hevc", "yuv420p", Some("aac"), "30/1", "30/1");
        assert!(needs_transcode(&p));
    }

    #[test]
    fn prores_is_transcoded() {
        let p = probe("prores", "yuv422p10le", None, "30/1", "30/1");
        assert!(needs_transcode(&p));
    }

    #[test]
    fn ten_bit_h264_is_transcoded() {
        let p = probe("h264", "yuv420p10le", Some("aac"), "30/1", "30/1");
        assert!(needs_transcode(&p));
    }

    #[test]
    fn unsafe_audio_is_transcoded() {
        let p = probe("h264", "yuv420p", Some("opus"), "30/1", "30/1");
        assert!(needs_transcode(&p));
    }

    #[test]
    fn vfr_h264_is_transcoded() {
        // avg 24.06 vs nominal 30 -> ~20% off -> variable frame rate
        let p = probe("h264", "yuv420p", Some("aac"), "30/1", "24000/1001");
        assert!(p.is_vfr());
        assert!(needs_transcode(&p));
    }

    #[test]
    fn constant_rates_are_not_vfr() {
        let p = probe("h264", "yuv420p", Some("aac"), "24000/1001", "24000/1001");
        assert!(!p.is_vfr());
        assert!(!needs_transcode(&p));
    }

    #[test]
    fn unparseable_rates_are_not_flagged_vfr() {
        let p = probe("h264", "yuv420p", Some("aac"), "0/0", "0/0");
        assert!(!p.is_vfr());
    }

    #[test]
    fn parse_rate_handles_common_rationals() {
        assert_eq!(parse_rate("30/1"), Some(30.0));
        let ntsc = parse_rate("24000/1001").unwrap();
        assert!((ntsc - 23.976).abs() < 0.01);
        assert_eq!(parse_rate("0/0"), None);
        assert_eq!(parse_rate("garbage"), None);
    }

    #[test]
    fn transcode_args_encode_safe_video_and_audio() {
        let p = probe("hevc", "yuv420p", Some("aac"), "30/1", "30/1");
        let args = build_transcode_args("in.mov", "out.mp4", &p);
        let joined = args.join(" ");
        assert!(joined.contains("-c:v libx264"));
        assert!(joined.contains("-pix_fmt yuv420p"));
        assert!(joined.contains("-c:a aac"));
        assert!(joined.contains("-movflags +faststart"));
        assert!(args.last().map(String::as_str) == Some("out.mp4"));
        // Not VFR -> no framerate forcing.
        assert!(!joined.contains("-vsync"));
    }

    #[test]
    fn transcode_args_force_cfr_when_vfr() {
        let p = probe("hevc", "yuv420p", Some("aac"), "30/1", "24000/1001");
        let args = build_transcode_args("in.mov", "out.mp4", &p);
        let joined = args.join(" ");
        assert!(joined.contains("-vsync cfr"));
        assert!(joined.contains("-r 30.000000"));
    }

    #[test]
    fn fnv1a_is_deterministic_and_sensitive() {
        assert_eq!(fnv1a(b"hello"), fnv1a(b"hello"));
        assert_ne!(fnv1a(b"hello"), fnv1a(b"world"));
    }

    /// Live end-to-end: build a ProRes `.mov` (WebView2 can't play it), prepare
    /// it, and confirm the result is an h264/aac transcode that re-probes safe.
    /// Gated behind `STUDIGO_TEST_MEDIA` (a writable directory).
    #[test]
    #[ignore]
    fn prepare_media_live_prores_transcode() {
        let Some(dir) = std::env::var_os("STUDIGO_TEST_MEDIA") else {
            return;
        };
        let dir = PathBuf::from(dir);
        std::fs::create_dir_all(&dir).expect("create test media dir");
        let ff = match FfmpegPaths::discover() {
            Ok(ff) => ff,
            Err(_) => {
                eprintln!("SKIP: ffmpeg not found");
                return;
            }
        };

        // A 2s 640x360 ProRes .mov with PCM audio — both outside the safe set.
        let mov = dir.join("prep_fixture.mov");
        let make = Command::new(&ff.ffmpeg)
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=640x360:rate=30:duration=2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                "-c:v",
                "prores_ks",
                "-profile:v",
                "0",
                "-c:a",
                "pcm_s16le",
                mov.to_str().unwrap(),
            ])
            .status()
            .expect("spawn ffmpeg to build fixture");
        assert!(make.success(), "fixture build failed");

        let prep = prepare_media(mov.to_str().unwrap()).expect("prepare_media");
        assert!(prep.transcoded, "ProRes .mov must be transcoded");
        assert!(
            Path::new(&prep.path).exists(),
            "transcode output missing: {}",
            prep.path
        );

        // The prepared file must re-probe as h264 + aac and be considered safe.
        let probe2 = probe_media(&ff, &prep.path).expect("re-probe prepared file");
        assert_eq!(probe2.video_codec, "h264");
        assert_eq!(probe2.audio_codec.as_deref(), Some("aac"));
        assert!(!needs_transcode(&probe2), "prepared file must be safe");
    }
}
