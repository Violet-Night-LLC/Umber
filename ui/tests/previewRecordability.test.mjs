import assert from "node:assert/strict";
import test from "node:test";

import { canRecordPreview } from "../src/previewRecordability.mjs";

test("recording is unavailable until a live preview frame exists", () => {
  assert.equal(canRecordPreview(true, false, { width: 960, height: 540 }), false);
});

test("recording is unavailable when capture is stopped or the canvas is missing", () => {
  assert.equal(canRecordPreview(false, true, { width: 960, height: 540 }), false);
  assert.equal(canRecordPreview(true, true, null), false);
});

test("recording is unavailable for a zero-sized canvas", () => {
  assert.equal(canRecordPreview(true, true, { width: 0, height: 540 }), false);
  assert.equal(canRecordPreview(true, true, { width: 960, height: 0 }), false);
});

test("recording becomes available for a live frame on a ready canvas", () => {
  assert.equal(canRecordPreview(true, true, { width: 960, height: 540 }), true);
});
