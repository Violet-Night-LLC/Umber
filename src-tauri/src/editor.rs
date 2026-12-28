//! AI clip-stitching editor.
//!
//! This module is a thin compatibility wrapper around [`crate::ai_agent`].
//! The stitching logic lives in [`crate::ai_agent`] to keep AI concerns
//! decoupled from the video capture and compositor modules. The [`AiAgent`]
//! trait defines the interface; [`OllamaAiAgent`] is the default
//! implementation backed by a local Ollama instance and FFmpeg.

use anyhow::Result;

pub use crate::ai_agent::{
    AiAgent, ClipAnalysis, EditPlan, FfmpegPaths, OllamaAiAgent, Segment, StitchParams,
    StitchResult,
};

/// Convenience wrapper that stitches clips using the default Ollama agent.
///
/// Only clip paths and the output path are required; output resolution and
/// the clip limit (8) use sensible defaults.
pub fn ai_stitch(input_paths: &[String], out_path: &str) -> Result<StitchResult> {
    ai_stitch_with(input_paths, out_path, 8)
}

/// Like [`ai_stitch`], with an explicit maximum number of clips in the edit.
pub fn ai_stitch_with(
    input_paths: &[String],
    out_path: &str,
    max_clips: usize,
) -> Result<StitchResult> {
    let agent = OllamaAiAgent::discover()?;
    agent.stitch(StitchParams {
        clip_paths: input_paths.to_vec(),
        out_path: out_path.to_string(),
        width: 1920,
        height: 1080,
        max_clips: max_clips.max(1),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ai_stitch_reexports_types() {
        // Ensures the public types are re-exported from ai_agent.
        let _params = StitchParams {
            clip_paths: vec!["C:\\clips\\a.mp4".to_string()],
            out_path: "C:\\out.mp4".to_string(),
            width: 1920,
            height: 1080,
            max_clips: 8,
        };
        let _name = OllamaAiAgent::discover()
            .map(|a| a.name().to_string())
            .unwrap_or_else(|_| "ollama".to_string());
        assert_eq!(_name, "ollama");
    }
}
