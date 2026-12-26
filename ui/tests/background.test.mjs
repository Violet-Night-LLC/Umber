// Unit tests for the pure background-replacement logic (features/background/index.ts).
// Run with: node --test tests/background.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_BACKGROUND_SETTINGS,
  MAX_BLUR_PX,
  MIN_BLUR_PX,
  PASS_THROUGH_COVERAGE,
  backgroundAppliesTo,
  clampBlurPx,
  coverFit,
  cropMaskSourceRect,
  personCoverage,
  resolveEffectiveMode,
  shouldPassThrough,
} from "../src/features/background/index.ts";

// ---------------------------------------------------------------------------
// backgroundAppliesTo
// ---------------------------------------------------------------------------

test("background applies to camera sources only", () => {
  assert.equal(backgroundAppliesTo("gopro"), true);
  assert.equal(backgroundAppliesTo("generic"), true);
  assert.equal(backgroundAppliesTo("screen"), false);
  assert.equal(backgroundAppliesTo("wifi"), false);
  assert.equal(backgroundAppliesTo("bluetooth"), false);
  assert.equal(backgroundAppliesTo("media:m1"), false);
});

// ---------------------------------------------------------------------------
// clampBlurPx
// ---------------------------------------------------------------------------

test("clampBlurPx clamps to the supported range", () => {
  assert.equal(clampBlurPx(0), MIN_BLUR_PX);
  assert.equal(clampBlurPx(-5), MIN_BLUR_PX);
  assert.equal(clampBlurPx(100), MAX_BLUR_PX);
  assert.equal(clampBlurPx(12.4), 12);
  assert.equal(clampBlurPx(20), 20);
});

test("clampBlurPx falls back to default for non-finite input", () => {
  assert.equal(clampBlurPx(NaN), DEFAULT_BACKGROUND_SETTINGS.blurPx);
  assert.equal(clampBlurPx(Infinity), DEFAULT_BACKGROUND_SETTINGS.blurPx);
});

// ---------------------------------------------------------------------------
// resolveEffectiveMode
// ---------------------------------------------------------------------------

test("resolveEffectiveMode: none stays none", () => {
  const s = { ...DEFAULT_BACKGROUND_SETTINGS, mode: "none" };
  assert.equal(resolveEffectiveMode(s, true), "none");
  assert.equal(resolveEffectiveMode(s, false), "none");
});

test("resolveEffectiveMode: image/video need an asset", () => {
  const image = { ...DEFAULT_BACKGROUND_SETTINGS, mode: "image" };
  const video = { ...DEFAULT_BACKGROUND_SETTINGS, mode: "video" };
  assert.equal(resolveEffectiveMode(image, false), "none");
  assert.equal(resolveEffectiveMode(image, true), "image");
  assert.equal(resolveEffectiveMode(video, false), "none");
  assert.equal(resolveEffectiveMode(video, true), "video");
});

test("resolveEffectiveMode: blur/black/white always apply", () => {
  for (const mode of ["blur", "black", "white"]) {
    const s = { ...DEFAULT_BACKGROUND_SETTINGS, mode };
    assert.equal(resolveEffectiveMode(s, false), mode);
    assert.equal(resolveEffectiveMode(s, true), mode);
  }
});

// ---------------------------------------------------------------------------
// personCoverage / shouldPassThrough
// ---------------------------------------------------------------------------

test("personCoverage counts pixels above threshold", () => {
  assert.equal(personCoverage([]), 0);
  assert.equal(personCoverage([0, 0, 1, 1]), 0.5);
  assert.equal(personCoverage([1, 1, 1, 1]), 1);
  assert.equal(personCoverage([0, 0, 0, 0]), 0);
  // Custom threshold
  assert.equal(personCoverage([0.4, 0.6], 0.5), 0.5);
  assert.equal(personCoverage([0.4, 0.6], 0.3), 1);
});

test("shouldPassThrough triggers below the coverage threshold", () => {
  assert.equal(shouldPassThrough(0), true);
  assert.equal(shouldPassThrough(PASS_THROUGH_COVERAGE - 0.001), true);
  assert.equal(shouldPassThrough(PASS_THROUGH_COVERAGE), false);
  assert.equal(shouldPassThrough(1), false);
  assert.equal(shouldPassThrough(NaN), true);
});

// ---------------------------------------------------------------------------
// coverFit
// ---------------------------------------------------------------------------

test("coverFit scales to cover and centers", () => {
  // 16:9 asset into a 4:3 cell -> width-driven, vertical overflow centered
  const fit = coverFit(1920, 1080, 800, 600);
  assert.ok(fit.dw >= 800, "covers cell width");
  assert.ok(fit.dh >= 600, "covers cell height");
  assert.equal(fit.dx, (800 - fit.dw) / 2);
  assert.equal(fit.dy, (600 - fit.dh) / 2);
  // Aspect preserved
  assert.ok(Math.abs(fit.dw / fit.dh - 1920 / 1080) < 1e-9);
});

test("coverFit: taller asset -> height-driven", () => {
  const fit = coverFit(720, 1280, 800, 600);
  assert.ok(fit.dh >= 600);
  assert.ok(fit.dw >= 800);
  assert.ok(Math.abs(fit.dw / fit.dh - 720 / 1280) < 1e-9);
});

test("coverFit: degenerate inputs yield zero rect", () => {
  assert.deepEqual(coverFit(0, 100, 800, 600), { dx: 0, dy: 0, dw: 0, dh: 0 });
  assert.deepEqual(coverFit(100, 100, 0, 600), { dx: 0, dy: 0, dw: 0, dh: 0 });
});

// ---------------------------------------------------------------------------
// cropMaskSourceRect
// ---------------------------------------------------------------------------

test("cropMaskSourceRect maps a crop proportionally into mask space", () => {
  // 1920x1080 element, 256x256 mask, crop = right half of frame
  const m = cropMaskSourceRect(1920, 1080, 960, 0, 960, 1080, 256, 256);
  assert.ok(Math.abs(m.dx - 128) < 1e-9);
  assert.equal(m.dy, 0);
  assert.ok(Math.abs(m.dw - 128) < 1e-9);
  assert.ok(Math.abs(m.dh - 256) < 1e-9);
});

test("cropMaskSourceRect: full frame maps to full mask", () => {
  const m = cropMaskSourceRect(640, 480, 0, 0, 640, 480, 256, 144);
  assert.equal(m.dx, 0);
  assert.equal(m.dy, 0);
  assert.equal(m.dw, 256);
  assert.equal(m.dh, 144);
});

test("cropMaskSourceRect: degenerate element size yields zero rect", () => {
  assert.deepEqual(cropMaskSourceRect(0, 0, 0, 0, 10, 10, 256, 256), { dx: 0, dy: 0, dw: 0, dh: 0 });
});