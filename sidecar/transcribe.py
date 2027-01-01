#!/usr/bin/env python3
"""
Kinera transcription sidecar — local, offline speech-to-text via faster-whisper.

Invoked by the Kinera Rust backend:

    python transcribe.py <audio_or_video> <out_srt> [--model base] [--language en]

Contract:
  * stdout is ALWAYS a single JSON object — either the result or {"error": ...}
    so the Rust side can parse it uniformly.
  * An .srt subtitle file is written to <out_srt>.
  * Exit code 0 on success, 1 on error. Diagnostics also go to stderr.

Works with any container ffmpeg/PyAV can decode (webm, mp4, mp3, wav, ...):
the audio track is extracted and transcribed; the video is ignored.
"""
import argparse
import json
import sys


def fmt_ts(seconds: float) -> str:
    """Format seconds as an SRT timestamp: HH:MM:SS,mmm."""
    if seconds < 0:
        seconds = 0.0
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Local offline transcription (faster-whisper)."
    )
    parser.add_argument("media", help="path to an audio or video file")
    parser.add_argument("out_srt", help="path to write the .srt subtitle file")
    parser.add_argument(
        "--model",
        default="base",
        help="faster-whisper model size (tiny/base/small/medium/...)",
    )
    parser.add_argument(
        "--language",
        default=None,
        help="force a language code (default: auto-detect)",
    )
    args = parser.parse_args()

    try:
        from faster_whisper import WhisperModel
    except ImportError:
        print(
            json.dumps(
                {
                    "error": "faster-whisper is not installed. "
                    "Run: pip install faster-whisper"
                }
            )
        )
        return 1

    try:
        model = WhisperModel(args.model, device="cpu", compute_type="int8")
        segments, info = model.transcribe(args.media, language=args.language)
        seg_list = [
            {"start": s.start, "end": s.end, "text": s.text.strip()}
            for s in segments
        ]
    except Exception as e:  # noqa: BLE001 - surface any failure as JSON
        print(json.dumps({"error": f"transcription failed: {e}"}))
        return 1

    try:
        lines = []
        for i, s in enumerate(seg_list, 1):
            lines.append(str(i))
            lines.append(f"{fmt_ts(s['start'])} --> {fmt_ts(s['end'])}")
            lines.append(s["text"])
            lines.append("")
        with open(args.out_srt, "w", encoding="utf-8") as f:
            f.write("\n".join(lines))
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"error": f"could not write {args.out_srt}: {e}"}))
        return 1

    text = " ".join(s["text"] for s in seg_list).strip()
    print(
        json.dumps(
            {
                "text": text,
                "language": info.language,
                "duration_secs": round(float(info.duration), 2),
                "srt_path": args.out_srt,
                "segment_count": len(seg_list),
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())