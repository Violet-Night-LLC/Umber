import assert from "node:assert/strict";
import test from "node:test";

import { computeSourceDraw, computeZoomCrop } from "../src/features/zoom/index.ts";

test("zoom = 1 returns the full frame", () => {
  const crop = computeZoomCrop(1920, 1080, 1);
  assert.deepEqual(crop, { sx: 0, sy: 0, sw: 1920, sh: 1080 });
});

test("zoom = 2 crops a centered half-size rectangle", () => {
  const crop = computeZoomCrop(1920, 1080, 2);
  assert.equal(crop.sw, 960);
  assert.equal(crop.sh, 540);
  assert.equal(crop.sx, 480); // (1920 - 960) / 2
  assert.equal(crop.sy, 270); // (1080 - 540) / 2
});

test("crop preserves the source aspect ratio at any zoom", () => {
  for (const zoom of [1, 1.5, 2, 2.5, 4]) {
    const crop = computeZoomCrop(1920, 1080, zoom);
    assert.ok(
      Math.abs(crop.sw / crop.sh - 1920 / 1080) < 1e-9,
      `aspect drift at zoom=${zoom}`
    );
  }
});

test("crop always stays within source bounds", () => {
  for (const zoom of [1, 1.5, 2, 3, 5]) {
    const crop = computeZoomCrop(1280, 720, zoom);
    assert.ok(crop.sx >= 0, `sx negative at zoom=${zoom}`);
    assert.ok(crop.sy >= 0, `sy negative at zoom=${zoom}`);
    assert.ok(crop.sx + crop.sw <= 1280 + 1e-9, `right edge past bound at zoom=${zoom}`);
    assert.ok(crop.sy + crop.sh <= 720 + 1e-9, `bottom edge past bound at zoom=${zoom}`);
  }
});

test("zoom below 1 is clamped to the full frame", () => {
  const crop = computeZoomCrop(1920, 1080, 0.5);
  assert.deepEqual(crop, { sx: 0, sy: 0, sw: 1920, sh: 1080 });
});

test("non-finite zoom falls back to the full frame", () => {
  assert.deepEqual(computeZoomCrop(640, 480, Number.NaN), {
    sx: 0,
    sy: 0,
    sw: 640,
    sh: 480,
  });
  assert.deepEqual(computeZoomCrop(640, 480, Number.POSITIVE_INFINITY), {
    sx: 0,
    sy: 0,
    sw: 640,
    sh: 480,
  });
});

test("degenerate source dimensions never yield a zero or negative crop", () => {
  const crop = computeZoomCrop(0, 0, 2);
  assert.ok(crop.sw > 0);
  assert.ok(crop.sh > 0);
});

// ---- computeSourceDraw: aspect-fit + zoom crop combined (the exact renderer math) ----

test("zoom = 1 reproduces the legacy letterbox fit exactly", () => {
  // 1920x1080 source into a 1920x1080 cell: full frame, no bars.
  const r = computeSourceDraw(1920, 1080, 0, 0, 1920, 1080, 1);
  assert.deepEqual(
    { sx: r.sx, sy: r.sy, sw: r.sw, sh: r.sh },
    { sx: 0, sy: 0, sw: 1920, sh: 1080 }
  );
  assert.deepEqual({ dx: r.dx, dy: r.dy, dw: r.dw, dh: r.dh }, { dx: 0, dy: 0, dw: 1920, dh: 1080 });

  // 4:3 source into a 16:9 cell: pillarbox (bars left/right), centered.
  const p = computeSourceDraw(1024, 768, 0, 0, 1920, 1080, 1);
  assert.equal(p.dx, (1920 - 1080 * (1024 / 768)) / 2);
  assert.equal(p.dw, 1080 * (1024 / 768));
  assert.equal(p.dy, 0);
  assert.equal(p.dh, 1080);
});

test("letterbox fit for a wide source into a tall cell", () => {
  // 16:9 source into a 4:3 cell: bars top/bottom, centered vertically.
  const r = computeSourceDraw(1920, 1080, 10, 20, 1440, 1080, 1);
  const expectedDh = 1440 / (1920 / 1080);
  assert.equal(r.dw, 1440);
  assert.ok(Math.abs(r.dh - expectedDh) < 1e-9);
  assert.equal(r.dx, 10);
  assert.ok(Math.abs(r.dy - (20 + (1080 - expectedDh) / 2)) < 1e-9);
});

test("zoom crops the source but never changes the destination rect", () => {
  const base = computeSourceDraw(1920, 1080, 0, 0, 1280, 720, 1);
  const zoomed = computeSourceDraw(1920, 1080, 0, 0, 1280, 720, 2);
  assert.deepEqual(
    { dx: zoomed.dx, dy: zoomed.dy, dw: zoomed.dw, dh: zoomed.dh },
    { dx: base.dx, dy: base.dy, dw: base.dw, dh: base.dh }
  );
  // Zoom 2 reads exactly the centered half of the source.
  assert.equal(zoomed.sw, 960);
  assert.equal(zoomed.sh, 540);
  assert.equal(zoomed.sx, 480);
  assert.equal(zoomed.sy, 270);
});

test("drawn result is never stretched: dest aspect === crop aspect", () => {
  const cases = [
    [1920, 1080, 1920, 1080, 1],
    [1920, 1080, 1280, 720, 1.75],
    [640, 480, 1920, 1080, 2.2],
    [3840, 2160, 960, 540, 1.3],
  ];
  for (const [sw, sh, cw, ch, zoom] of cases) {
    const r = computeSourceDraw(sw, sh, 0, 0, cw, ch, zoom);
    assert.ok(
      Math.abs(r.dw / r.dh - r.sw / r.sh) < 1e-9,
      `stretch detected for ${sw}x${sh} into ${cw}x${ch} @ ${zoom}x`
    );
  }
});