//! Local transcription sidecar integration.
//!
//! Invokes the Python `sidecar/transcribe.py` (faster-whisper) to turn a
//! recording into a transcript + an `.srt` subtitle file. Fully offline.
//!
//! Discovery mirrors the FFmpeg pattern in `ai_agent`: an env override
//! (`STUDIGO_PYTHON`, `STUDIGO_SIDECAR`) first, then sensible fallbacks.

use std::process::Command;

/// Result of a transcription — mirrors the sidecar's JSON output.
#[derive(Debug, Clone, serde::Serialize)]
pub struct TranscribeResult {
    pub text: String,
    pub language: String,
    pub duration_secs: f64,
    pub srt_path: String,
    pub segment_count: u32,
}

/// Parse the sidecar's stdout. It always prints a single JSON object; an
/// `{"error": ...}` object means the transcription failed.
pub fn parse_transcribe_output(stdout: &str) -> Result<TranscribeResult, String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Err("Transcription sidecar returned no output.".to_string());
    }
    let value: serde_json::Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Could not parse sidecar output: {e}"))?;
    if let Some(err) = value.get("error").and_then(|e| e.as_str()) {
        return Err(err.to_string());
    }
    Ok(TranscribeResult {
        text: value["text"].as_str().unwrap_or_default().to_string(),
        language: value["language"].as_str().unwrap_or_default().to_string(),
        duration_secs: value["duration_secs"].as_f64().unwrap_or(0.0),
        srt_path: value["srt_path"].as_str().unwrap_or_default().to_string(),
        segment_count: value["segment_count"].as_u64().unwrap_or(0) as u32,
    })
}

/// Resolve the Python interpreter: `STUDIGO_PYTHON` env var, else `python` on PATH.
pub fn find_python() -> String {
    std::env::var("STUDIGO_PYTHON").unwrap_or_else(|_| "python".to_string())
}

/// Resolve `transcribe.py`: `STUDIGO_SIDECAR` env var, else candidates relative
/// to the current exe and the working directory (covers dev + test runs).
pub fn find_sidecar_script() -> Result<String, String> {
    if let Ok(p) = std::env::var("STUDIGO_SIDECAR") {
        if !p.is_empty() {
            return Ok(p);
        }
    }
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("sidecar").join("transcribe.py"));
            candidates.push(dir.join("..").join("sidecar").join("transcribe.py"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("sidecar").join("transcribe.py"));
        candidates.push(cwd.join("..").join("sidecar").join("transcribe.py"));
    }
    for c in candidates {
        if c.is_file() {
            return Ok(c.to_string_lossy().into_owned());
        }
    }
    Err(
        "transcribe.py not found. Set STUDIGO_SIDECAR to its full path, or install \
         faster-whisper (pip install faster-whisper)."
            .to_string(),
    )
}

/// Run the transcription sidecar on `media`, writing subtitles to `out_srt`.
/// Blocking — Tauri callers must run this via `spawn_blocking`.
pub fn run_transcription(
    media: &str,
    out_srt: &str,
    model: &str,
) -> Result<TranscribeResult, String> {
    let python = find_python();
    let script = find_sidecar_script()?;
    let output = Command::new(&python)
        .arg(&script)
        .arg(media)
        .arg(out_srt)
        .arg("--model")
        .arg(model)
        .output()
        .map_err(|e| format!("Could not run the transcription sidecar ({python} {script}): {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    match parse_transcribe_output(&stdout) {
        // A clean result means success, even if the exit code looked odd.
        Ok(result) => Ok(result),
        // No usable result: prefer the sidecar's JSON error, else stderr.
        Err(parse_err) => {
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                let stderr = stderr.trim();
                if !stderr.is_empty() {
                    Err(format!("Transcription failed: {stderr}"))
                } else {
                    Err(parse_err)
                }
            } else {
                Err(parse_err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_extracts_every_field() {
        let json = r#"{"text": "hello world", "language": "en", "duration_secs": 7.2, "srt_path": "/tmp/x.srt", "segment_count": 2}"#;
        let r = parse_transcribe_output(json).unwrap();
        assert_eq!(r.text, "hello world");
        assert_eq!(r.language, "en");
        assert!((r.duration_secs - 7.2).abs() < 1e-9);
        assert_eq!(r.srt_path, "/tmp/x.srt");
        assert_eq!(r.segment_count, 2);
    }

    #[test]
    fn parse_surfaces_sidecar_error() {
        let json =
            r#"{"error": "faster-whisper is not installed. Run: pip install faster-whisper"}"#;
        let err = parse_transcribe_output(json).unwrap_err();
        assert!(err.contains("faster-whisper"), "got: {err}");
    }

    #[test]
    fn parse_rejects_empty_output() {
        assert!(parse_transcribe_output("   ").is_err());
    }

    #[test]
    fn parse_rejects_garbage() {
        assert!(parse_transcribe_output("not json at all").is_err());
    }

    /// Hits the real Python sidecar. Skipped unless `STUDIGO_TEST_MEDIA` points
    /// at an audio/video file. Run:
    /// `STUDIGO_TEST_MEDIA=/path/to.clip cargo test --lib -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn run_transcription_live() {
        let media = match std::env::var("STUDIGO_TEST_MEDIA") {
            Ok(m) => m,
            Err(_) => {
                eprintln!("set STUDIGO_TEST_MEDIA to an audio/video file to run this");
                return;
            }
        };
        let out_srt = std::env::temp_dir()
            .join("kinera-live-transcript.srt")
            .to_string_lossy()
            .into_owned();
        let result =
            run_transcription(&media, &out_srt, "base").expect("live transcription failed");
        assert!(!result.text.is_empty(), "expected some transcript text");
        assert!(result.segment_count > 0);
        assert!(std::path::Path::new(&result.srt_path).is_file());
        println!(
            "transcribed ({}s, {}): {}",
            result.duration_secs, result.language, result.text
        );
    }
}
