//! Clip comparison — renders two clips together with the local FFmpeg:
//! simultaneous split-screen (`hstack`) or back-to-back sequential (`concat`).
//! Purely deterministic FFmpeg composition; no AI involved.
//!
//! Reuses `FfmpegPaths` discovery from `ai_agent` (STUDIGO_FFMPEG env, PATH,
//! known install locations), so it works wherever AI Highlights does.

use std::process::Command;

use crate::ai_agent::FfmpegPaths;

/// How the two clips are laid out in the output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CompareMode {
    /// Left | right, playing at the same time.
    Split,
    /// Left plays fully, then right (back-to-back).
    Sequential,
}

/// Which audio the output keeps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CompareAudio {
    /// Split: the left clip's audio. Sequential: each clip's own audio.
    Keep,
    /// Silent output.
    Silent,
}

/// Result of a comparison render.
#[derive(Debug, Clone, serde::Serialize)]
pub struct CompareResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub duration_secs: f64,
}

/// What ffprobe tells us about one input.
#[derive(Debug, Clone)]
struct MediaInfo {
    width: u32,
    height: u32,
    duration_secs: f64,
    has_audio: bool,
}

/// Probe a media file's video dimensions, duration, and audio presence.
fn probe(ff: &FfmpegPaths, path: &str) -> Result<MediaInfo, String> {
    let output = Command::new(&ff.ffprobe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            path,
        ])
        .output()
        .map_err(|e| format!("ffprobe failed to run: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffprobe could not read {path}: {}", stderr.trim()));
    }
    let value: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("ffprobe returned bad JSON for {path}: {e}"))?;

    let mut width = 0u32;
    let mut height = 0u32;
    let mut has_audio = false;
    if let Some(streams) = value["streams"].as_array() {
        for s in streams {
            match s["codec_type"].as_str() {
                Some("video") => {
                    if width == 0 {
                        width = s["width"].as_u64().unwrap_or(0) as u32;
                        height = s["height"].as_u64().unwrap_or(0) as u32;
                    }
                }
                Some("audio") => has_audio = true,
                _ => {}
            }
        }
    }
    if width == 0 || height == 0 {
        return Err(format!("Could not read video dimensions of {path}"));
    }
    let duration_secs = value["format"]["duration"]
        .as_str()
        .and_then(|d| d.parse::<f64>().ok())
        .unwrap_or(0.0);
    Ok(MediaInfo {
        width,
        height,
        duration_secs,
        has_audio,
    })
}

/// Build the ffmpeg argument list for a comparison render. Split from execution
/// so the filtergraph logic can be unit-tested without running ffmpeg.
fn build_args(
    left: &str,
    right: &str,
    out: &str,
    mode: CompareMode,
    audio: CompareAudio,
    left_info: &MediaInfo,
    right_info: &MediaInfo,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-y".to_string(),
        "-i".to_string(),
        left.to_string(),
        "-i".to_string(),
        right.to_string(),
    ];
    let la = left_info.has_audio;
    let ra = right_info.has_audio;

    if mode == CompareMode::Split {
        // Scale both to a common height (the smaller one — never upscale), then
        // hstack side by side. Output width = scaled widths summed.
        let h = left_info.height.min(right_info.height);
        let mut filter =
            format!("[0:v]scale=-2:{h}[l];[1:v]scale=-2:{h}[r];[l][r]hstack=inputs=2[v]");
        let mut maps: Vec<String> = vec!["-map".to_string(), "[v]".to_string()];
        let keep_audio = audio == CompareAudio::Keep && la;
        if keep_audio {
            maps.extend([
                "-map".to_string(),
                "0:a".to_string(),
                "-c:a".to_string(),
                "aac".to_string(),
            ]);
        } else {
            maps.push("-an".to_string());
        }
        args.push("-filter_complex".to_string());
        args.push(std::mem::take(&mut filter));
        args.extend(maps);
        // End when the shorter clip ends.
        args.extend([
            "-shortest".to_string(),
            "-c:v".to_string(),
            "libx264".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
        ]);
        args.push(out.to_string());
    } else {
        // Sequential: letterbox/pad both clips to the left clip's resolution at
        // a common fps, then concat back-to-back.
        let w = left_info.width;
        let h = left_info.height;
        let scale = format!(
            "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30"
        );
        // Concat audio only when BOTH clips have it (concat needs matching
        // audio on every segment); otherwise video-only.
        let concat_audio = audio == CompareAudio::Keep && la && ra;
        let mut filter = format!("[0:v]{scale}[v0];[1:v]{scale}[v1]");
        let maps: Vec<String> = if concat_audio {
            filter.push_str(
                ";[0:a]aformat=sample_rates=48000:channel_layouts=stereo[a0];\
                 [1:a]aformat=sample_rates=48000:channel_layouts=stereo[a1]",
            );
            filter.push_str(";[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]");
            vec![
                "-map".to_string(),
                "[v]".to_string(),
                "-map".to_string(),
                "[a]".to_string(),
                "-c:a".to_string(),
                "aac".to_string(),
            ]
        } else {
            filter.push_str(";[v0][v1]concat=n=2:v=1:a=0[v]");
            vec!["-map".to_string(), "[v]".to_string(), "-an".to_string()]
        };
        args.push("-filter_complex".to_string());
        args.push(std::mem::take(&mut filter));
        args.extend(maps);
        args.extend([
            "-c:v".to_string(),
            "libx264".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
        ]);
        args.push(out.to_string());
    }
    args
}

/// Render the comparison. Blocking — Tauri callers must run via `spawn_blocking`.
pub fn compare_clips(
    left: &str,
    right: &str,
    out: &str,
    mode: CompareMode,
    audio: CompareAudio,
) -> Result<CompareResult, String> {
    let ff = FfmpegPaths::discover().map_err(|e| format!("FFmpeg not found: {e}"))?;
    let left_info = probe(&ff, left)?;
    let right_info = probe(&ff, right)?;

    let args = build_args(left, right, out, mode, audio, &left_info, &right_info);
    let status = Command::new(&ff.ffmpeg)
        .args(&args)
        .status()
        .map_err(|e| format!("Could not run ffmpeg: {e}"))?;
    if !status.success() {
        return Err("ffmpeg comparison render failed (see ffmpeg output for detail)".to_string());
    }

    let out_info = probe(&ff, out)?;
    Ok(CompareResult {
        output_path: out.to_string(),
        width: out_info.width,
        height: out_info.height,
        duration_secs: out_info.duration_secs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(w: u32, h: u32, audio: bool) -> MediaInfo {
        MediaInfo {
            width: w,
            height: h,
            duration_secs: 3.0,
            has_audio: audio,
        }
    }

    fn has(args: &[String], needle: &str) -> bool {
        args.iter().any(|a| a.contains(needle))
    }

    #[test]
    fn split_stacks_at_common_height() {
        let l = info(1920, 1080, true);
        let r = info(1280, 720, true);
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Split,
            CompareAudio::Keep,
            &l,
            &r,
        );
        let filter = args
            .iter()
            .find(|a| a.contains("hstack"))
            .cloned()
            .unwrap_or_default();
        // Common height = min(1080, 720) = 720; both scaled to it.
        assert!(filter.contains("scale=-2:720[l]"), "got filter: {filter}");
        assert!(filter.contains("scale=-2:720[r]"), "got filter: {filter}");
        assert!(has(&args, "hstack=inputs=2"));
    }

    #[test]
    fn split_keeps_left_audio_when_present() {
        let l = info(640, 360, true);
        let r = info(640, 360, true);
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Split,
            CompareAudio::Keep,
            &l,
            &r,
        );
        assert!(has(&args, "0:a"), "should map left audio");
        assert!(
            !args.iter().any(|a| a == "-an"),
            "should not silence when keeping audio"
        );
    }

    #[test]
    fn split_silent_has_no_audio() {
        let l = info(640, 360, true);
        let r = info(640, 360, true);
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Split,
            CompareAudio::Silent,
            &l,
            &r,
        );
        assert!(args.iter().any(|a| a == "-an"));
        assert!(!has(&args, "0:a"));
    }

    #[test]
    fn split_keep_without_left_audio_falls_back_to_silent() {
        let l = info(640, 360, false); // left has NO audio
        let r = info(640, 360, true);
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Split,
            CompareAudio::Keep,
            &l,
            &r,
        );
        assert!(
            args.iter().any(|a| a == "-an"),
            "left silent => -an (not right's audio)"
        );
    }

    #[test]
    fn split_ends_at_shorter_clip() {
        let l = info(640, 360, false);
        let r = info(640, 360, false);
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Split,
            CompareAudio::Silent,
            &l,
            &r,
        );
        assert!(args.iter().any(|a| a == "-shortest"));
    }

    #[test]
    fn sequential_concats_in_order() {
        let l = info(1920, 1080, false);
        let r = info(1280, 720, false);
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Sequential,
            CompareAudio::Silent,
            &l,
            &r,
        );
        let filter = args
            .iter()
            .find(|a| a.contains("concat"))
            .cloned()
            .unwrap_or_default();
        assert!(
            filter.contains("[v0][v1]concat=n=2:v=1:a=0[v]"),
            "got: {filter}"
        );
    }

    #[test]
    fn sequential_pads_to_left_resolution() {
        let l = info(1920, 1080, false);
        let r = info(1280, 720, false);
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Sequential,
            CompareAudio::Silent,
            &l,
            &r,
        );
        let filter = args
            .iter()
            .find(|a| a.contains("pad"))
            .cloned()
            .unwrap_or_default();
        assert!(
            filter.contains("scale=1920:1080"),
            "should target left res: {filter}"
        );
        assert!(filter.contains("pad=1920:1080"));
    }

    #[test]
    fn sequential_keeps_audio_only_when_both_have_it() {
        let both = (info(640, 360, true), info(640, 360, true));
        let args = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Sequential,
            CompareAudio::Keep,
            &both.0,
            &both.1,
        );
        let filter = args
            .iter()
            .find(|a| a.contains("concat"))
            .cloned()
            .unwrap_or_default();
        assert!(
            filter.contains("concat=n=2:v=1:a=1[v][a]"),
            "both audio => a=1: {filter}"
        );

        let mixed = (info(640, 360, true), info(640, 360, false)); // right silent
        let args2 = build_args(
            "l.mp4",
            "r.mp4",
            "o.mp4",
            CompareMode::Sequential,
            CompareAudio::Keep,
            &mixed.0,
            &mixed.1,
        );
        let filter2 = args2
            .iter()
            .find(|a| a.contains("concat"))
            .cloned()
            .unwrap_or_default();
        assert!(
            filter2.contains("concat=n=2:v=1:a=0[v]"),
            "missing audio => video-only: {filter2}"
        );
    }

    /// Renders real clips with the local FFmpeg. Skipped unless
    /// `STUDIGO_TEST_CLIPS` lists two comma-separated clip paths. Run:
    /// `STUDIGO_TEST_CLIPS=a.mp4,b.mp4 cargo test --lib compare_clips_live -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn compare_clips_live() {
        let clips_var = match std::env::var("STUDIGO_TEST_CLIPS") {
            Ok(s) => s,
            Err(_) => {
                eprintln!("set STUDIGO_TEST_CLIPS to two comma-separated clips to run this");
                return;
            }
        };
        let mut clips = clips_var
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let (left, right) = match (clips.next(), clips.next()) {
            (Some(l), Some(r)) => (l, r),
            _ => {
                eprintln!("STUDIGO_TEST_CLIPS needs at least two clips");
                return;
            }
        };

        let split_out = std::env::temp_dir()
            .join("kinera-compare-live-split.mp4")
            .to_string_lossy()
            .into_owned();
        let split = compare_clips(
            &left,
            &right,
            &split_out,
            CompareMode::Split,
            CompareAudio::Keep,
        )
        .expect("split compare failed");
        assert!(std::path::Path::new(&split.output_path).is_file());
        assert!(split.width > 0 && split.height > 0);
        println!(
            "SPLIT: {}x{} over {:.1}s",
            split.width, split.height, split.duration_secs
        );

        let seq_out = std::env::temp_dir()
            .join("kinera-compare-live-seq.mp4")
            .to_string_lossy()
            .into_owned();
        let seq = compare_clips(
            &left,
            &right,
            &seq_out,
            CompareMode::Sequential,
            CompareAudio::Keep,
        )
        .expect("sequential compare failed");
        assert!(std::path::Path::new(&seq.output_path).is_file());
        println!(
            "SEQUENTIAL: {}x{} over {:.1}s",
            seq.width, seq.height, seq.duration_secs
        );
    }
}
