import assert from "node:assert/strict";
import test from "node:test";

import {
  COUNTDOWN_FROM,
  beginCountdown,
  beginRecording,
  chooseRecordingMimeType,
  formatDuration,
  failRecording,
  initialRecordingState,
  markStopped,
  nextCountdownValue,
  recordingFileName,
  resetRecording,
  stillFileName,
  withError,
} from "../src/features/recording/index.ts";

const idle = initialRecordingState();

test("formatDuration renders MM:SS", () => {
  assert.equal(formatDuration(0), "00:00");
  assert.equal(formatDuration(5), "00:05");
  assert.equal(formatDuration(65), "01:05");
  assert.equal(formatDuration(3661), "61:01");
});

test("initial state is idle and empty", () => {
  assert.deepEqual(idle, { state: "idle", duration: 0, filePath: null, error: null });
});

test("countdown starts at three and ticks down to null", () => {
  assert.equal(COUNTDOWN_FROM, 3);
  const seen = [COUNTDOWN_FROM];
  let current = COUNTDOWN_FROM;
  for (;;) {
    const next = nextCountdownValue(current);
    if (next === null) break;
    seen.push(next);
    current = next;
  }
  assert.deepEqual(seen, [3, 2, 1]);
});

test("beginCountdown enters countdown and keeps duration/error context", () => {
  const prev = { state: "recording", duration: 42, filePath: null, error: "keep" };
  assert.deepEqual(beginCountdown(prev), {
    state: "countdown",
    duration: 42,
    filePath: null,
    error: "keep",
  });
});

test("beginRecording resets to a fresh recording state", () => {
  assert.deepEqual(beginRecording(), { state: "recording", duration: 0, filePath: null, error: null });
});

test("markStopped keeps duration and flags stopped", () => {
  const prev = { ...idle, state: "recording", duration: 17 };
  assert.deepEqual(markStopped(prev), { state: "stopped", duration: 17, filePath: null, error: null });
});

test("failRecording marks idle with an error and keeps duration", () => {
  const prev = { ...idle, state: "recording", duration: 9 };
  assert.deepEqual(failRecording(prev, "boom"), { state: "idle", duration: 9, filePath: null, error: "boom" });
});

test("withError annotates the current state without changing phase", () => {
  const prev = { ...idle, state: "recording", duration: 3 };
  assert.deepEqual(withError(prev, "no frame"), {
    state: "recording",
    duration: 3,
    filePath: null,
    error: "no frame",
  });
});

test("resetRecording clears duration, path and error back to idle", () => {
  const prev = { state: "recording", duration: 12, filePath: "/tmp/x.webm", error: "old" };
  assert.deepEqual(resetRecording(prev), { state: "idle", duration: 0, filePath: null, error: null });
  assert.deepEqual(resetRecording(prev, "new"), { state: "idle", duration: 0, filePath: null, error: "new" });
});

test("chooseRecordingMimeType prefers vp9 and falls back through the candidate list", () => {
  assert.equal(chooseRecordingMimeType(() => true), "video/webm;codecs=vp9");
  assert.equal(
    chooseRecordingMimeType((type) => type === "video/webm;codecs=vp8"),
    "video/webm;codecs=vp8"
  );
  assert.equal(chooseRecordingMimeType((type) => type === "video/webm"), "video/webm");
  assert.equal(chooseRecordingMimeType(() => false), null);
});

test("stillFileName builds a Windows-safe PNG name", () => {
  const name = stillFileName(new Date("2026-12-25T21:30:45.123Z"));
  assert.equal(name, "studi-go-still-2026-12-25T21-30-45-123Z.png");
  assert.ok(!/[.:]/.test(name.slice(0, -4)), "filename must avoid : and . on Windows");
});
test("recordingFileName builds a Windows-safe WebM name", () => {
  const name = recordingFileName(new Date("2026-12-25T21:30:45.123Z"));
  assert.equal(name, "studi-go-recording-2026-12-25T21-30-45-123Z.webm");
});
