// Auto-framing crop math tests.
//
// Run with: npm test (node --test, from the ui folder)
//
// computeSubjectCrop / lerpCrop are pure and resolution-independent, so they
// are verified without a camera — the same approach as zoom-crop.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  computeSubjectCrop,
  lerpCrop,
  DEFAULT_VERTICAL_BIAS,
} from "../src/features/framing/index.ts";
import { computeFitRect, computeZoomCrop } from "../src/features/zoom/index.ts";

// A 1920x1080 source with a centered face.
const SW = 1920;
const SH = 1080;
const CENTER_FACE = { cx: 960, cy: 540, w: 300, h: 300 };

test("computeSubjectCrop: no face falls back to the dead-center crop", () => {
  const crop = computeSubjectCrop(null, { sourceWidth: SW, sourceHeight: SH, zoom: 2 });
  const ref = computeZoomCrop(SW, SH, 2);
  assert.equal(crop.sx, ref.sx);
  assert.equal(crop.sy, ref.sy);
  assert.equal(crop.sw, ref.sw);
  assert.equal(crop.sh, ref.sh);
});

test("computeSubjectCrop: crop size = source / zoom (aspect preserved)", () => {
  const crop = computeSubjectCrop(CENTER_FACE, { sourceWidth: SW, sourceHeight: SH, zoom: 2 });
  assert.ok(Math.abs(crop.sw - SW / 2) < 1e-6);
  assert.ok(Math.abs(crop.sh - SH / 2) < 1e-6);
});

test("computeSubjectCrop: a centered face yields a horizontally centered crop", () => {
  const crop = computeSubjectCrop(CENTER_FACE, { sourceWidth: SW, sourceHeight: SH, zoom: 2 });
  const cropCx = crop.sx + crop.sw / 2;
  assert.ok(Math.abs(cropCx - CENTER_FACE.cx) < 1e-6, `crop center x ${cropCx} != ${CENTER_FACE.cx}`);
  // Vertical: face sits at DEFAULT_VERTICAL_BIAS of the crop height.
  const expectedCy = CENTER_FACE.cy - DEFAULT_VERTICAL_BIAS * crop.sh + crop.sh / 2;
  const cropCy = crop.sy + crop.sh / 2;
  assert.ok(Math.abs(cropCy - expectedCy) < 1e-6);
});

test("computeSubjectCrop: an off-center face shifts the crop toward it", () => {
  // cx chosen so the crop is not clamped by the source edge (480 <= cx <= 1440 at zoom 2).
  const leftFace = { cx: 600, cy: 540, w: 300, h: 300 };
  const crop = computeSubjectCrop(leftFace, { sourceWidth: SW, sourceHeight: SH, zoom: 2 });
  const centered = computeZoomCrop(SW, SH, 2);
  assert.ok(crop.sx < centered.sx, `expected crop pulled left: ${crop.sx} >= ${centered.sx}`);
  // Face should sit at horizontalBias (0.5) of the crop.
  const faceXInCrop = (leftFace.cx - crop.sx) / crop.sw;
  assert.ok(Math.abs(faceXInCrop - 0.5) < 1e-6);
});

test("computeSubjectCrop: crop is clamped inside the source frame", () => {
  // Face near the right edge — crop must not extend past the source width.
  const edgeFace = { cx: 1850, cy: 540, w: 100, h: 100 };
  const crop = computeSubjectCrop(edgeFace, { sourceWidth: SW, sourceHeight: SH, zoom: 2 });
  assert.ok(crop.sx >= 0);
  assert.ok(crop.sy >= 0);
  assert.ok(crop.sx + crop.sw <= SW + 1e-6, `crop right edge ${crop.sx + crop.sw} > ${SW}`);
  assert.ok(crop.sy + crop.sh <= SH + 1e-6);
});

test("computeSubjectCrop: zoom = 1 forces the full frame", () => {
  const crop = computeSubjectCrop(CENTER_FACE, { sourceWidth: SW, sourceHeight: SH, zoom: 1 });
  assert.equal(crop.sx, 0);
  assert.equal(crop.sy, 0);
  assert.equal(crop.sw, SW);
  assert.equal(crop.sh, SH);
});

test("computeSubjectCrop: vertical bias places the face above center (headroom)", () => {
  const crop = computeSubjectCrop(CENTER_FACE, {
    sourceWidth: SW,
    sourceHeight: SH,
    zoom: 2,
    verticalBias: 0.4,
  });
  const expectedSy = CENTER_FACE.cy - 0.4 * crop.sh;
  assert.ok(Math.abs(crop.sy - expectedSy) < 1e-6);
});

test("lerpCrop: factor 0 holds, factor 1 snaps, between interpolates", () => {
  const prev = { sx: 0, sy: 0, sw: 100, sh: 100 };
  const target = { sx: 100, sy: 50, sw: 200, sh: 200 };
  assert.deepEqual(lerpCrop(prev, target, 0), prev);
  assert.deepEqual(lerpCrop(prev, target, 1), target);
  const half = lerpCrop(prev, target, 0.5);
  assert.equal(half.sx, 50);
  assert.equal(half.sy, 25);
  assert.equal(half.sw, 150);
  assert.equal(half.sh, 150);
});

test("lerpCrop: repeated steps converge toward the target", () => {
  let crop = { sx: 0, sy: 0, sw: 100, sh: 100 };
  const target = { sx: 100, sy: 100, sw: 100, sh: 100 };
  for (let i = 0; i < 60; i += 1) crop = lerpCrop(crop, target, 0.2);
  assert.ok(Math.abs(crop.sx - target.sx) < 1, `sx did not converge: ${crop.sx}`);
  assert.ok(Math.abs(crop.sy - target.sy) < 1, `sy did not converge: ${crop.sy}`);
});

test("computeFitRect: wide source into a square cell pillarboxes (crop-independent)", () => {
  // 16:9 source into a square cell -> srcAspect > targetAspect -> fit by width.
  const fit = computeFitRect(1920, 1080, 0, 0, 500, 500);
  assert.ok(Math.abs(fit.dw - 500) < 1e-6);
  assert.ok(Math.abs(fit.dh - 500 * (1080 / 1920)) < 1e-6);
});