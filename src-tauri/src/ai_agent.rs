//! AI agent service for clip stitching.
//!
//! Provides a trait-based, decoupled interface for AI-powered video stitching.
//! The agent receives clip paths and output parameters, and returns a final
//! path/status. It has no dependency on the video capture or compositor modules.
//!
//! # Pipeline
//!
//!   1. Probe each clip (ffprobe): duration, resolution, fps, has_audio.
//!   2. Extract a representative frame per clip (ffmpeg) and ask the vision model
//!      what the subject/action is and how "interesting" it is (0-10).
//!   3. A reasoning model reads all analyses and returns an edit plan: which clips,
//!      in what order, trimmed to what window.
//!   4. FFmpeg renders the plan: per-clip trim/scale + chained xfade transitions.
//!
//! Original files are never modified; a new combined file is produced.

use anyhow::{anyhow, Context, Result};
use base64::Engine;
use log::{info, warn};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

// ---------------------------------------------------------------------------
// Public trait interface
// ---------------------------------------------------------------------------

/// Parameters for a stitching job. Only the data the agent needs: clip paths
/// and desired output parameters.
#[derive(Debug, Clone)]
pub struct StitchParams {
    /// Paths to the source clips (never modified).
    pub clip_paths: Vec<String>,
    /// Absolute path where the rendered output will be written.
    pub out_path: String,
    /// Output width in pixels.
    pub width: u32,
    /// Output height in pixels.
    pub height: u32,
    /// Maximum number of clips to include in the final edit.
    pub max_clips: usize,
}

impl Default for StitchParams {
    fn default() -> Self {
        StitchParams {
            clip_paths: Vec::new(),
            out_path: String::new(),
            width: 1920,
            height: 1080,
            max_clips: 8,
        }
    }
}

/// Result of a stitching operation.
#[derive(Debug, Clone, Serialize)]
pub struct StitchResult {
    /// Absolute path of the rendered output.
    pub output_path: String,
    /// Total output duration (seconds).
    pub duration_secs: f64,
    /// Number of segments in the final edit.
    pub segment_count: usize,
    /// Human summary of the agent's reasoning.
    pub rationale: String,
    /// AI-generated shareable title for the highlight reel.
    pub title: String,
    /// AI-generated shareable description for the highlight reel.
    pub description: String,
}

/// Trait for AI stitching services.
///
/// Implementations are decoupled from the video capture and compositor modules.
/// An agent only receives clip paths and output parameters and returns a final
/// path/status.
pub trait AiAgent: Send + Sync {
    /// Stitch the given clips into a single output video.
    fn stitch(&self, params: StitchParams) -> Result<StitchResult>;

    /// Human-readable name of the agent (for logging/telemetry).
    fn name(&self) -> &str;
}

// ---------------------------------------------------------------------------
// Public types (serialized to the frontend)
// ---------------------------------------------------------------------------

/// Analysis of a single clip produced by the vision "eyes" model.
#[derive(Debug, Clone, Serialize)]
pub struct ClipAnalysis {
    pub path: String,
    pub name: String,
    pub duration_secs: f64,
    pub width: i32,
    pub height: i32,
    pub has_audio: bool,
    /// 0-10 how interesting / worth keeping this clip is.
    pub interest: f32,
    /// Short subject description from the vision model.
    pub subject: String,
    /// Short action description from the vision model.
    pub action: String,
}

/// Ordered, trimmed edit plan produced by the reasoning "director" model.
#[derive(Debug, Clone, Serialize)]
pub struct EditPlan {
    /// Ordered, trimmed clip segments.
    pub segments: Vec<Segment>,
    /// Total output duration (seconds).
    pub duration_secs: f64,
    /// Human summary of the agent's reasoning.
    pub rationale: String,
}

/// A single segment in the edit plan.
#[derive(Debug, Clone, Serialize)]
pub struct Segment {
    /// Original file path (never modified).
    pub source_path: String,
    /// Where in the source to start (seconds).
    pub trim_start: f64,
    /// How long to include (seconds).
    pub duration: f64,
    /// Transition into this segment: first segment is "none".
    pub transition: String,
}

// ---------------------------------------------------------------------------
// Config & defaults
// ---------------------------------------------------------------------------

/// Where FFmpeg/ffprobe live. If `STUDIGO_FFMPEG` is set it is used as-is (dir or
/// full binary path); otherwise a set of common install locations is probed.
pub struct FfmpegPaths {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

impl FfmpegPaths {
    pub fn discover() -> Result<Self> {
        if let Ok(custom) = std::env::var("STUDIGO_FFMPEG") {
            let p = PathBuf::from(&custom);
            if p.is_dir() {
                let ffmpeg = p.join("ffmpeg.exe");
                let ffprobe = p.join("ffprobe.exe");
                if ffmpeg.exists() && ffprobe.exists() {
                    return Ok(Self { ffmpeg, ffprobe });
                }
            }
            let candidate = if p.extension().is_none() {
                p.with_extension("exe")
            } else {
                p
            };
            if candidate.exists() {
                let ffprobe = candidate.with_file_name("ffprobe.exe");
                return Ok(Self {
                    ffmpeg: candidate,
                    ffprobe,
                });
            }
        }

        let home = std::env::var("USERPROFILE").unwrap_or_else(|_| "C:\\Users\\".into());
        let probes: Vec<PathBuf> = vec![
            PathBuf::from("ffmpeg.exe"),
            PathBuf::from(format!(
                "{}\\tools\\ffmpeg\\ffmpeg-9.0.1-essentials_build\\bin\\ffmpeg.exe",
                home
            )),
            PathBuf::from("C:\\ffmpeg\\bin\\ffmpeg.exe"),
            PathBuf::from("C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe"),
        ];

        for ffmpeg in probes {
            if ffmpeg.exists() {
                let ffprobe = ffmpeg.with_file_name("ffprobe.exe");
                if ffprobe.exists() {
                    return Ok(Self { ffmpeg, ffprobe });
                }
            }
        }
        Err(anyhow!(
            "FFmpeg not found. Set STUDIGO_FFMPEG to the ffmpeg.exe path or directory containing ffmpeg.exe/ffprobe.exe."
        ))
    }

    fn command(&self, tool: &str) -> Command {
        let bin = if tool == "ffprobe" {
            &self.ffprobe
        } else {
            &self.ffmpeg
        };
        Command::new(bin)
    }
}

/// Default local Ollama endpoint.
const OLLAMA_URL: &str = "http://localhost:11434/api/generate";
/// Vision model used to "watch" each clip's representative frame.
const VISION_MODEL: &str = "gemma4-e4b-it-vision:latest";
/// Reasoning model used to direct the edit (ordering/trims).
const DIRECTOR_MODEL: &str = "qwen3:4b";

/// Crossfade transition duration (seconds).
const TRANSITION_SECS: f64 = 0.5;

/// A file chosen for stitching. Accepts either a raw path or a convertFileSrc
/// `asset://` / http URI which is decoded back to a file path.
fn normalize_input_path(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches(['"', '\'']);
    if trimmed.contains("://") || trimmed.starts_with("asset:") {
        // Best effort: strip a trailing query/fragment and use the tail as the path.
        let path = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
        let path = path.replace("asset://localhost/", "");
        path.replace("http://asset.localhost/", "")
            .replace('/', "\\")
            .replace("%20", " ")
    } else {
        trimmed.to_string()
    }
}

// ---------------------------------------------------------------------------
// Stage 1 — probing + single-frame extraction
// ---------------------------------------------------------------------------

/// Probe one clip with ffprobe (JSON) and extract duration/resolution/has_audio.
fn probe_clip(ff: &FfmpegPaths, path: &str) -> Result<(f64, i32, i32, bool)> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(anyhow!("Clip not found: {path}"));
    }
    let mut cmd = ff.command("ffprobe");
    cmd.args(["-v", "error", "-print_format", "json", "-show_streams"])
        .arg(path);
    let out = cmd.output().context("failed to run ffprobe")?;
    let json: serde_json::Value =
        serde_json::from_slice(&out.stdout).context("ffprobe json parse")?;

    let mut duration = 0.0_f64;
    let mut width = 0_i32;
    let mut height = 0_i32;
    let mut has_audio = false;

    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        for st in streams {
            let codec_type = st.get("codec_type").and_then(|c| c.as_str()).unwrap_or("");
            if codec_type == "video" {
                width = st.get("width").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                height = st.get("height").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                duration = st
                    .get("duration")
                    .and_then(|d| d.as_str())
                    .and_then(|d| d.parse::<f64>().ok())
                    .unwrap_or(0.0);
            } else if codec_type == "audio" {
                has_audio = true;
                if duration == 0.0 {
                    duration = st
                        .get("duration")
                        .and_then(|d| d.as_str())
                        .and_then(|d| d.parse::<f64>().ok())
                        .unwrap_or(0.0);
                }
            }
        }
    }
    // Fallback: format duration.
    if duration == 0.0 {
        duration = json
            .get("format")
            .and_then(|f| f.get("duration"))
            .and_then(|d| d.as_str())
            .and_then(|d| d.parse::<f64>().ok())
            .unwrap_or(0.0);
    }
    if duration <= 0.0 {
        return Err(anyhow!("Could not determine duration for {path}"));
    }
    Ok((duration, width, height, has_audio))
}

/// Extract a single representative frame (midpoint) from a clip to a temp JPEG.
fn extract_frame(ff: &FfmpegPaths, path: &str, at_secs: f64, out_jpg: &Path) -> Result<()> {
    let mut cmd = ff.command("ffmpeg");
    cmd.args([
        "-y",
        "-ss",
        &format!("{at_secs:.2}"),
        "-i",
        path,
        "-frames:v",
        "1",
        "-q:v",
        "3",
    ])
    .arg(out_jpg);
    let out = cmd
        .output()
        .context("failed to run ffmpeg frame extraction")?;
    if !out.status.success() {
        warn!(
            "ffmpeg frame extract stderr: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        return Err(anyhow!("ffmpeg failed to extract frame from {path}"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Stage 2 — vision "eyes": ask the vision model what the clip shows
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct VisionReply {
    response: Option<String>,
}

/// Ask the vision model, given a base64 frame, to describe subject/action and
/// rate how interesting the moment is (0–10). Returns JSON text; we parse leniently.
fn vision_analyze(
    ff: &FfmpegPaths,
    clip: &str,
    name: &str,
    duration: f64,
) -> Result<(f32, String, String)> {
    let temp = tempfile::NamedTempFile::new()?;
    let jpg = temp.path();
    let at = (duration / 2.0).clamp(0.0, (duration - 0.1).max(0.0));
    extract_frame(ff, clip, at, jpg)?;

    let bytes = std::fs::read(jpg).context("read frame")?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    drop(temp); // close/delete temp after reading

    let prompt = format!(
        "Look at this single video frame from a clip named \"{}\". \
         Describe in 8 words what the SUBJECT and ACTION are. \
         Then rate the cinematic / storytelling INTEREST of this moment from 0 to 10 \
         (10 = fascinating, 0 = boring). \
         Reply with ONLY JSON like {{\"subject\":\"...\",\"action\":\"...\",\"interest\":5}}.",
        name
    );

    let body = serde_json::json!({
        "model": VISION_MODEL,
        "prompt": prompt,
        "images": [b64],
        "format": "json",
        "stream": false,
        "options": { "temperature": 0.2 }
    });

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()?;
    let resp: VisionReply = client
        .post(OLLAMA_URL)
        .json(&body)
        .send()
        .context("Ollama vision request failed")?
        .json()
        .context("Ollama vision bad response")?;

    let text = resp.response.unwrap_or_default();
    let parsed = parse_json_object(&text);
    let interest = parsed
        .get("interest")
        .and_then(|v| v.as_f64())
        .map(|f| f as f32)
        .unwrap_or(5.0)
        .clamp(0.0, 10.0);
    let subject = parsed
        .get("subject")
        .and_then(|v| v.as_str())
        .unwrap_or("subject")
        .to_string();
    let action = parsed
        .get("action")
        .and_then(|v| v.as_str())
        .unwrap_or("moment")
        .to_string();

    info!("vision[{name}]: interest={interest:.1} subject={subject} action={action}");
    Ok((interest, subject, action))
}

// ---------------------------------------------------------------------------
// Stage 3 — the director: produce an ordered, trimmed edit plan
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct DirectorClip {
    name: String,
    subject: String,
    action: String,
    interest: f32,
    duration: f64,
}

/// A clip selection directed by the director model: which clip, and which
/// trim window (in source seconds) to keep.
#[derive(Debug, Clone)]
pub struct DirectedClip {
    pub name: String,
    pub start: f64,
    pub duration: f64,
}

/// The director model's full output: clip selections, the editing rationale,
/// and a shareable title + description for the finished reel.
#[derive(Debug, Clone)]
struct DirectorPlan {
    clips: Vec<DirectedClip>,
    rationale: String,
    title: String,
    description: String,
}

/// Parse the director's (lenient) JSON reply into a [`DirectorPlan`]. Missing
/// or malformed fields fall back to empty strings; [`OllamaAiAgent::stitch`]
/// replaces those with sensible defaults.
fn parse_director_plan(text: &str) -> DirectorPlan {
    let parsed = parse_json_object(text);
    let rationale = parsed
        .get("rationale")
        .and_then(|r| r.as_str())
        .unwrap_or("No rationale provided.")
        .to_string();
    let title = parsed
        .get("title")
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let description = parsed
        .get("description")
        .and_then(|d| d.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let mut clips = Vec::new();
    if let Some(list) = parsed.get("clips").and_then(|c| c.as_array()) {
        for item in list {
            let name = item
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or("")
                .to_string();
            let start = item
                .get("start")
                .and_then(|d| d.as_f64())
                .unwrap_or(0.0)
                .max(0.0);
            let duration = item.get("duration").and_then(|d| d.as_f64()).unwrap_or(5.0);
            clips.push(DirectedClip {
                name,
                start,
                duration,
            });
        }
    }
    DirectorPlan {
        clips,
        rationale,
        title,
        description,
    }
}

/// Build the editing prompt and ask the reasoning model for a plan.
///
/// Returns the directed clip selections (in the model's chosen order) and the
/// one-sentence rationale. Selections are resolved against the analyses by
/// [`plan_to_segments`]; an empty list means "fall back to the baseline".
fn make_plan(analyses: &[ClipAnalysis], max_clips: usize) -> Result<DirectorPlan> {
    let clips: Vec<DirectorClip> = analyses
        .iter()
        .map(|a| DirectorClip {
            name: a.name.clone(),
            subject: a.subject.clone(),
            action: a.action.clone(),
            interest: a.interest,
            duration: a.duration_secs,
        })
        .collect();

    let prompt = format!(
        "You are an experienced video editor. Below are analyzed video clips (name, subject, action, \
         interest 0-10, duration in seconds). \
         Pick the MOST VISUALLY COMPELLING clips to make ONE short, coherent, publish-ready compilation. \
         Choose their ORDER to tell a coherent flow (best/most interesting first or a logical narrative), \
         and for each pick the most interesting DURATION (seconds) to keep, up to its full length. \
         Use at most {} clips. \
         Prefer clips with higher interest. Also write a short catchy TITLE (max 60 characters) and a \
         one- or two-sentence DESCRIPTION for sharing this reel. Reply with ONLY JSON: \
         {{\"clips\":[{{\"name\":\"clipName\",\"start\":0,\"duration\":5}}, ...], \"rationale\":\"one sentence\", \"title\":\"short catchy title (max 60 characters)\", \"description\":\"one or two sentences for sharing this reel\"}}. \
         Clips: {}",
        max_clips.min(clips.len()),
        serde_json::to_string(&clips)?
    );

    let body = serde_json::json!({
        "model": DIRECTOR_MODEL,
        "prompt": prompt,
        "format": "json",
        "stream": false,
        "options": { "temperature": 0.3 }
    });
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()?;
    let resp: VisionReply = client
        .post(OLLAMA_URL)
        .json(&body)
        .send()
        .context("Ollama director request failed")?
        .json()
        .context("Ollama director bad response")?;
    let text = resp.response.unwrap_or_default();
    info!("director plan: {text}");

    let plan = parse_director_plan(&text);
    info!("director selected {} clip(s)", plan.clips.len());
    Ok(plan)
}

/// Map the director's plan onto renderable segments against the analyses.
///
/// Resolution rules (deterministic):
/// - Names match case-insensitively; otherwise a unique substring match wins.
///   Ambiguous or unknown names are skipped.
/// - Each selection is clamped to the clip's real length: `start >= 0`,
///   `start + duration <= duration_secs`, and `duration >= 1s`.
/// - A source clip can be selected at most once (first pick wins).
/// - At most `max_clips` segments are produced, in the plan's order.
///
/// Returns `None` when nothing usable survives, so the caller can fall back
/// to the interest-sorted baseline.
pub fn plan_to_segments(
    analyses: &[ClipAnalysis],
    plan: &[DirectedClip],
    max_clips: usize,
) -> Option<Vec<(usize, f64, f64)>> {
    const MIN_SEGMENT_SECS: f64 = 1.0;
    let mut out: Vec<(usize, f64, f64)> = Vec::new();
    let mut used: Vec<String> = Vec::new();
    for directed in plan {
        if out.len() >= max_clips {
            break;
        }
        let needle = directed.name.trim().to_lowercase();
        if needle.is_empty() {
            continue;
        }
        let mut candidates: Vec<usize> = analyses
            .iter()
            .enumerate()
            .filter(|(_, a)| a.name.to_lowercase() == needle)
            .map(|(i, _)| i)
            .collect();
        if candidates.is_empty() {
            candidates = analyses
                .iter()
                .enumerate()
                .filter(|(_, a)| {
                    let n = a.name.to_lowercase();
                    n.contains(&needle) || needle.contains(&n)
                })
                .map(|(i, _)| i)
                .collect();
            if candidates.len() != 1 {
                continue;
            }
        }
        let idx = candidates[0];
        let a = &analyses[idx];
        let path_key = a.path.to_lowercase();
        if used.contains(&path_key) {
            continue;
        }
        let max_start = (a.duration_secs - MIN_SEGMENT_SECS).max(0.0);
        let start = directed.start.max(0.0).min(max_start);
        let duration = directed
            .duration
            .max(MIN_SEGMENT_SECS)
            .min(a.duration_secs - start);
        used.push(path_key);
        out.push((idx, start, duration));
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

// ---------------------------------------------------------------------------
// Stage 4 — render: normalize + chain xfade transitions + output
// ---------------------------------------------------------------------------

/// Turn the analyses + director plan into ordered segments and render the MP4.
///
/// When the director's plan resolves to usable segments (see
/// [`plan_to_segments`]), those drive the render: clip choice, order, and trim
/// windows come from the model. Otherwise the render falls back to the
/// deterministic baseline: interest-descending order, midpoint windows capped
/// at 6s.
fn render(
    ff: &FfmpegPaths,
    analyses: &[ClipAnalysis],
    plan: &[DirectedClip],
    max_clips: usize,
    out_path: &str,
    width: i32,
    height: i32,
) -> Result<EditPlan> {
    if analyses.is_empty() {
        return Err(anyhow!("render: no analyzed clips"));
    }

    // Segments as (analysis index, trim start, duration).
    let selected: Vec<(usize, f64, f64)> = plan_to_segments(analyses, plan, max_clips)
        .unwrap_or_else(|| {
            let mut order: Vec<usize> = (0..analyses.len()).collect();
            order.sort_by(|&x, &y| analyses[y].interest.total_cmp(&analyses[x].interest));
            order.truncate(max_clips.max(1));
            order
                .into_iter()
                .map(|i| {
                    let a = &analyses[i];
                    let d = a.duration_secs.min(6.0);
                    (i, ((a.duration_secs - d) / 2.0).max(0.0), d)
                })
                .collect()
        });

    let seg_durs: Vec<f64> = selected.iter().map(|(_, _, d)| *d).collect();
    let seg_starts: Vec<f64> = selected.iter().map(|(_, s, _)| *s).collect();

    // Per-segment trim/scale/crop, each emitting [vK].
    let mut filter_parts: Vec<String> = Vec::new();
    for (i, _seg) in selected.iter().enumerate() {
        filter_parts.push(format!(
            "[{i}:v]trim=start={start:.3}:duration={dur:.3},setpts=PTS-STARTPTS,\
             scale={width}:{height}:force_original_aspect_ratio=decrease,\
             crop={width}:{height},setsar=1,format=yuv420p[v{i}]",
            start = seg_starts[i],
            dur = seg_durs[i]
        ));
    }

    // Chain crossfades between consecutive segments.
    let mut prev = String::from("[v0]");
    let mut cumulative_duration = seg_durs[0];
    let mut last_label = String::from("[v0]");
    for (i, seg_dur) in seg_durs[1..].iter().enumerate() {
        let idx = i + 1;
        // xfade offset = total media shown before this transition begins, minus
        // the overlap consumed by the transition itself.
        let offset_prev = cumulative_duration - TRANSITION_SECS;
        let xlabel = format!("[x{idx}]");
        let seg = format!(
            "{prev}[v{idx}]xfade=transition=fade:duration={TRANSITION_SECS:.3}:offset={offset_prev:.3}{xlabel}"
        );
        filter_parts.push(seg);
        cumulative_duration = offset_prev + seg_dur;
        prev = xlabel.clone();
        last_label = xlabel;
    }

    filter_parts.push(format!("{last_label}format=yuv420p[outv]"));

    if let Some(parent) = Path::new(out_path).parent() {
        std::fs::create_dir_all(parent)?;
    }
    if Path::new(out_path).exists() {
        let _ = std::fs::remove_file(out_path);
    }

    let mut cmd = ff.command("ffmpeg");
    for (idx, _, _) in selected.iter() {
        cmd.arg("-i").arg(&analyses[*idx].path);
    }
    cmd.args([
        "-filter_complex",
        &filter_parts.join(";"),
        "-map",
        "[outv]",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        // No audio in the composite output (keeps the render robust); the original
        // per-clip audio files are never modified on disk.
        "-an",
        "-y",
        out_path,
    ]);

    info!("rendering {} segments -> {out_path}", selected.len());
    let out = cmd.output().context("ffmpeg render failed")?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        for line in err.lines().take(8) {
            warn!("ffmpeg stderr | {line}");
        }
        return Err(anyhow!("ffmpeg render failed: {}", first_err_line(&err)));
    }

    // Combined output length = sum of segment durations minus overlapped transitions.
    let total =
        seg_durs.iter().sum::<f64>() - TRANSITION_SECS * (selected.len().saturating_sub(1) as f64);

    let segments = selected
        .iter()
        .enumerate()
        .map(|(i, (idx, start, dur))| Segment {
            source_path: analyses[*idx].path.clone(),
            trim_start: *start,
            duration: *dur,
            transition: if i == 0 {
                "none".to_string()
            } else {
                "fade".to_string()
            },
        })
        .collect();

    Ok(EditPlan {
        segments,
        duration_secs: total,
        rationale: String::new(),
    })
}

// ---------------------------------------------------------------------------
// OllamaAiAgent — default implementation of the AiAgent trait
// ---------------------------------------------------------------------------

/// Default Ollama-backed AI agent implementation.
///
/// The agent orchestrates ffprobe, ffmpeg, and a local Ollama instance (vision
/// "eyes" + reasoning "director") to produce a publish-ready stitched video. It
/// is completely decoupled from the video capture and compositor modules.
pub struct OllamaAiAgent {
    ff: FfmpegPaths,
}

impl OllamaAiAgent {
    /// Discover FFmpeg on the system and construct a new agent.
    pub fn discover() -> Result<Self> {
        info!("discovering ffmpeg for AI stitching agent");
        Ok(Self {
            ff: FfmpegPaths::discover()?,
        })
    }
}

impl AiAgent for OllamaAiAgent {
    fn stitch(&self, params: StitchParams) -> Result<StitchResult> {
        info!(
            "starting AI stitch to {} (agent={}, clips={})",
            params.out_path,
            self.name(),
            params.clip_paths.len()
        );

        // Probe + analyze each clip (vision).
        let mut analyses = Vec::new();
        for raw in &params.clip_paths {
            let path = normalize_input_path(raw);
            let name = Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            let (dur, w, h, has_audio) = probe_clip(&self.ff, &path)?;
            let (interest, subject, action) = vision_analyze(&self.ff, &path, &name, dur)
                .unwrap_or((5.0, "unknown".into(), "moment".into()));

            analyses.push(ClipAnalysis {
                path,
                name,
                duration_secs: dur,
                width: w,
                height: h,
                has_audio,
                interest,
                subject,
                action,
            });
        }

        if analyses.is_empty() {
            return Err(anyhow!("No valid clips to stitch."));
        }

        let max_clips = params.max_clips.max(1);
        let directed_plan = make_plan(&analyses, max_clips).unwrap_or_else(|e| {
            warn!("director planning failed ({e}); using interest-sorted fallback");
            DirectorPlan {
                clips: Vec::new(),
                rationale: "Auto-ordered by visual interest.".to_string(),
                title: "Highlight Reel".to_string(),
                description: String::new(),
            }
        });

        let mut plan = render(
            &self.ff,
            &analyses,
            &directed_plan.clips,
            max_clips,
            &params.out_path,
            params.width as i32,
            params.height as i32,
        )?;
        plan.rationale = directed_plan.rationale;

        let title = if directed_plan.title.trim().is_empty() {
            "Highlight Reel".to_string()
        } else {
            directed_plan.title
        };
        let description = if directed_plan.description.trim().is_empty() {
            format!(
                "A {}-segment highlight reel directed by your local AI.",
                plan.segments.len()
            )
        } else {
            directed_plan.description
        };

        info!(
            "AI stitch complete (agent={}, output={}, segments={}, duration={:.1})",
            self.name(),
            params.out_path,
            plan.segments.len(),
            plan.duration_secs
        );

        Ok(StitchResult {
            output_path: params.out_path.clone(),
            duration_secs: plan.duration_secs,
            segment_count: plan.segments.len(),
            rationale: plan.rationale,
            title,
            description,
        })
    }

    fn name(&self) -> &str {
        "ollama"
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Best-effort parse: extract the first JSON object from a (possibly chatty) string.
fn parse_json_object(s: &str) -> serde_json::Value {
    let trimmed = s.trim();
    // Try direct parse first.
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return v;
    }
    // Otherwise find the outermost { ... }.
    if let Some(start) = trimmed.find('{') {
        if let Some(end) = trimmed.rfind('}') {
            if end > start {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&trimmed[start..=end]) {
                    return v;
                }
            }
        }
    }
    serde_json::json!({})
}

fn first_err_line(stderr: &str) -> String {
    stderr
        .lines()
        .map(|l| l.trim())
        .find(|l| l.contains("Error") || l.contains("error"))
        .unwrap_or("see stderr")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_input_path_plain() {
        assert_eq!(normalize_input_path(r"C:\clips\a.mp4"), r"C:\clips\a.mp4");
    }

    #[test]
    fn test_normalize_input_path_asset_uri() {
        let out = normalize_input_path("asset://localhost/C:/clips/a%20b.mp4");
        assert!(out.contains("a%20b.mp4") || out.contains("a b.mp4"));
    }

    #[test]
    fn test_parse_json_object_direct() {
        let v = parse_json_object(r#"{"interest":7,"subject":"dog"}"#);
        assert_eq!(v["interest"], 7);
        assert_eq!(v["subject"], "dog");
    }

    #[test]
    fn test_parse_json_object_embedded() {
        let v = parse_json_object("Sure! Here: {\"action\":\"running\"} Done.");
        assert_eq!(v["action"], "running");
    }

    #[test]
    fn test_parse_director_plan_extracts_fields() {
        let plan = parse_director_plan(
            r#"{"clips":[{"name":"a.mp4","start":1,"duration":4}],"rationale":"best moments","title":"Trail Run Highlights","description":"A quick cut of the best trail moments."}"#,
        );
        assert_eq!(plan.clips.len(), 1);
        assert_eq!(plan.clips[0].name, "a.mp4");
        assert_eq!(plan.title, "Trail Run Highlights");
        assert_eq!(plan.description, "A quick cut of the best trail moments.");
        assert_eq!(plan.rationale, "best moments");
    }

    #[test]
    fn test_parse_director_plan_handles_missing_fields() {
        let plan = parse_director_plan(r#"{"clips":[]}"#);
        assert!(plan.clips.is_empty());
        assert_eq!(plan.title, "");
        assert_eq!(plan.description, "");
        assert_eq!(plan.rationale, "No rationale provided.");
    }

    #[test]
    fn test_probe_clip_missing_file() {
        let ff = FfmpegPaths::discover().ok();
        if let Some(ff) = ff {
            let r = probe_clip(&ff, "Z:/definitely/not/here.mp4");
            assert!(r.is_err());
        }
    }

    #[test]
    fn test_stitch_params_default() {
        let p = StitchParams::default();
        assert_eq!(p.width, 1920);
        assert_eq!(p.height, 1080);
        assert_eq!(p.max_clips, 8);
        assert!(p.clip_paths.is_empty());
    }

    fn clip(name: &str, duration_secs: f64, interest: f32) -> ClipAnalysis {
        ClipAnalysis {
            path: format!("clips/{name}"),
            name: name.to_string(),
            duration_secs,
            width: 1920,
            height: 1080,
            has_audio: false,
            interest,
            subject: "s".into(),
            action: "a".into(),
        }
    }

    #[test]
    fn test_plan_to_segments_honors_plan_order_and_trims() {
        let analyses = vec![
            clip("a.mp4", 30.0, 9.0),
            clip("b.mp4", 20.0, 5.0),
            clip("c.mp4", 40.0, 7.0),
        ];
        let plan = vec![
            DirectedClip {
                name: "c.mp4".into(),
                start: 10.0,
                duration: 5.0,
            },
            DirectedClip {
                name: "a.mp4".into(),
                start: 0.0,
                duration: 6.0,
            },
        ];
        let segs = plan_to_segments(&analyses, &plan, 8).expect("plan should resolve");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0], (2, 10.0, 5.0)); // c first, exactly as directed
        assert_eq!(segs[1], (0, 0.0, 6.0));
    }

    #[test]
    fn test_plan_to_segments_clamps_to_clip_length() {
        let analyses = vec![clip("short.mp4", 4.0, 5.0)];
        let plan = vec![DirectedClip {
            name: "short.mp4".into(),
            start: 100.0,
            duration: 99.0,
        }];
        let segs = plan_to_segments(&analyses, &plan, 8).expect("plan should resolve");
        let (_, start, dur) = segs[0];
        assert!(start <= 3.0, "start must leave >=1s: {start}");
        assert!((start + dur) <= 4.0 + 1e-9, "window exceeds clip");
        assert!(dur >= 1.0);
    }

    #[test]
    fn test_plan_to_segments_skips_unknown_duplicate_and_ambiguous() {
        let analyses = vec![
            clip("trip.mp4", 10.0, 5.0),
            clip("trip2.mp4", 10.0, 5.0),
            clip("solo.mp4", 10.0, 5.0),
        ];
        let plan = vec![
            DirectedClip {
                name: "nope.mp4".into(),
                start: 0.0,
                duration: 5.0,
            }, // unknown
            DirectedClip {
                name: "trip".into(),
                start: 0.0,
                duration: 5.0,
            }, // ambiguous
            DirectedClip {
                name: "solo.mp4".into(),
                start: 0.0,
                duration: 5.0,
            },
            DirectedClip {
                name: "SOLO.MP4".into(),
                start: 1.0,
                duration: 4.0,
            }, // duplicate
        ];
        let segs = plan_to_segments(&analyses, &plan, 8).expect("plan should resolve");
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].0, 2); // only solo.mp4 survived
    }

    #[test]
    fn test_plan_to_segments_substring_name_match() {
        let analyses = vec![clip("beach_day.mp4", 12.0, 6.0)];
        let plan = vec![DirectedClip {
            name: "beach_day".into(), // no extension; unique substring
            start: 2.0,
            duration: 3.0,
        }];
        let segs = plan_to_segments(&analyses, &plan, 8).expect("substring should resolve");
        assert_eq!(segs[0], (0, 2.0, 3.0));
    }

    #[test]
    fn test_plan_to_segments_truncates_at_max_clips() {
        let analyses = vec![
            clip("a.mp4", 10.0, 9.0),
            clip("b.mp4", 10.0, 8.0),
            clip("c.mp4", 10.0, 7.0),
        ];
        let plan = vec![
            DirectedClip {
                name: "a.mp4".into(),
                start: 0.0,
                duration: 5.0,
            },
            DirectedClip {
                name: "b.mp4".into(),
                start: 0.0,
                duration: 5.0,
            },
            DirectedClip {
                name: "c.mp4".into(),
                start: 0.0,
                duration: 5.0,
            },
        ];
        let segs = plan_to_segments(&analyses, &plan, 2).expect("plan should resolve");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].0, 0);
        assert_eq!(segs[1].0, 1);
    }

    #[test]
    fn test_plan_to_segments_empty_or_unresolvable_plan_returns_none() {
        let analyses = vec![clip("a.mp4", 10.0, 5.0)];
        assert!(plan_to_segments(&analyses, &[], 8).is_none());
        let bad = vec![DirectedClip {
            name: "zzz.mp4".into(),
            start: 0.0,
            duration: 5.0,
        }];
        assert!(plan_to_segments(&analyses, &bad, 8).is_none());
    }

    /// Full-pipeline smoke test: probes + (best-effort) vision + renders a stitched
    /// output. Skips silently when the fixture clips or FFmpeg aren't present so the
    /// CI suite stays hermetic.
    #[test]
    fn test_ai_stitch_end_to_end() {
        let tmp = std::env::temp_dir();
        let a = tmp.join("outA.mp4");
        let b = tmp.join("outB.mp4");
        if !a.exists() || !b.exists() {
            eprintln!("skipping e2e: fixture clips missing");
            return;
        }
        let ff = match FfmpegPaths::discover() {
            Ok(f) => f,
            Err(_) => {
                eprintln!("skipping e2e: ffmpeg not found");
                return;
            }
        };
        let out = tmp.join(format!("stitch-test-{}.mp4", std::process::id()));
        let _ = std::fs::remove_file(&out);

        let a_str = a.to_string_lossy();
        let b_str = b.to_string_lossy();
        let out_str = out.to_string_lossy();

        let agent = OllamaAiAgent { ff };
        let ffmpeg_exists = agent.ff.ffmpeg.exists();
        let result = agent.stitch(StitchParams {
            clip_paths: vec![a_str.as_ref().to_string(), b_str.as_ref().to_string()],
            out_path: out_str.as_ref().to_string(),
            width: 1920,
            height: 1080,
            max_clips: 8,
        });

        match result {
            Ok(r) => {
                assert!(Path::new(&r.output_path).exists(), "output not created");
                assert!(r.segment_count > 0, "no segments in plan");
                eprintln!(
                    "e2e ok: output={} duration={:.1}s segments={}",
                    r.output_path, r.duration_secs, r.segment_count
                );
                let _ = std::fs::remove_file(&out);
            }
            Err(e) => {
                // Vision/model may be unavailable; but the render shouldn't be the
                // blocker unless ffmpeg is genuinely broken. Surface for diagnosis.
                eprintln!("ai_stitch e2e returned: {e}");
                if !ffmpeg_exists {
                    return;
                }
                // ffmpeg existed and probing worked, so a failure here is meaningful.
                panic!("ai_stitch e2e failed: {e}");
            }
        }
    }
}
