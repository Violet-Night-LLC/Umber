//! AI Companion — a general-purpose conversational partner that can also *see*
//! the camera feed. Fully local (Ollama); no cloud APIs, no per-minute fees.
//!
//! # Design
//!
//! On-demand vision, not a continuous stream: each user message *may* carry a
//! single camera snapshot (base64 JPEG). The companion replies with text. This
//! keeps model calls throttled to the user's own typing pace — the simplest,
//! most predictable throttle — instead of burning GPU on a fixed frame rate.
//!
//! The persona is deliberately general (partner / confidant / expert / right
//! hand), **not** a coach.

use std::time::Duration;

use serde::Deserialize;

/// Local Ollama endpoint (matches `ai_agent`).
const OLLAMA_URL: &str = "http://localhost:11434/api/generate";
/// Vision-capable model: holds a conversation *and* describes camera frames.
const COMPANION_MODEL: &str = "gemma4-e4b-it-vision:latest";
/// Persona: a general companion — explicitly not a coach.
const SYSTEM_PROMPT: &str = "You are someone's always-there AI companion: a single \
conversational partner who adapts to whatever the day needs — a sounding board for \
thinking through ideas, a trusted confidant, a straight-talking expert, or a capable \
right hand getting things done. Talk like a sharp, warm person, not a corporate \
assistant. Be concise by default and go deeper only when the user wants it. When the \
user shares a camera frame you can see it; mention what you notice naturally when it \
helps, and answer questions about what you see plainly. You are NOT a coach: do not \
default to motivation, drills, or training plans unless explicitly asked. Prioritise \
being genuinely useful and honest.";

/// The slice of an Ollama `/api/generate` reply we care about. Unknown fields
/// (model, created_at, thinking, done, …) are ignored by serde.
#[derive(Deserialize)]
struct OllamaReply {
    response: Option<String>,
}

/// Build the Ollama request body for one companion turn. Split out from the
/// network call so the shape can be unit-tested without a live model.
fn build_body(message: &str, image_b64: Option<&str>) -> serde_json::Value {
    let mut body = serde_json::json!({
        "model": COMPANION_MODEL,
        "prompt": message,
        "system": SYSTEM_PROMPT,
        "stream": false,
        "options": { "temperature": 0.7 }
    });
    if let Some(img) = image_b64 {
        body["images"] = serde_json::json!([img]);
    }
    body
}

/// Send one companion turn (a message plus an optional camera frame) to the
/// local model and return the reply text.
///
/// Blocking by design — Tauri callers must run this via `spawn_blocking`.
/// Returns `Err` with a human-readable context string on any failure.
pub fn companion_respond(message: &str, image_b64: Option<&str>) -> Result<String, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Empty message.".to_string());
    }

    let body = build_body(message, image_b64);
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp: OllamaReply = client
        .post(OLLAMA_URL)
        .json(&body)
        .send()
        .map_err(|e| format!("Ollama companion request failed: {e}"))?
        .json()
        .map_err(|e| format!("Ollama companion bad response: {e}"))?;

    let reply = resp.response.unwrap_or_default();
    let reply = reply.trim();
    if reply.is_empty() {
        return Err("The companion returned an empty reply.".to_string());
    }
    Ok(reply.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_body_without_image_has_no_images_key() {
        let body = build_body("hello", None);
        assert_eq!(body["model"], COMPANION_MODEL);
        assert_eq!(body["prompt"], "hello");
        assert!(body.get("images").is_none(), "no image => no images key");
        // The persona is always present so the companion never loses its voice.
        assert!(body["system"].as_str().unwrap().contains("companion"));
    }

    #[test]
    fn build_body_with_image_includes_base64_frame() {
        let body = build_body("what do you see?", Some("abc123base64"));
        assert_eq!(body["images"][0], "abc123base64");
    }

    #[test]
    fn empty_message_is_rejected_before_any_network_call() {
        let err = companion_respond("   ", None).unwrap_err();
        assert!(err.contains("Empty"), "got: {err}");
    }

    /// Hits the live local model. Skipped by default; run with
    /// `cargo test --lib -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn companion_respond_against_live_ollama() {
        let reply = companion_respond("Reply with exactly the three words: hello there you", None)
            .expect("live companion call failed");
        assert!(!reply.is_empty());
        println!("companion said: {reply}");
    }
}
