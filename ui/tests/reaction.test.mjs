import assert from "node:assert/strict";
import test from "node:test";

import { orderSceneDrawables } from "../src/features/reaction/index.ts";

test("default order keeps fixed sources first (camera left, clip right)", () => {
  assert.deepEqual(
    orderSceneDrawables(["gopro"], ["media:clip1"], false),
    ["gopro", "media:clip1"],
  );
});

test("mediaFirst puts the clip in the leading (left/primary) slot", () => {
  assert.deepEqual(
    orderSceneDrawables(["gopro"], ["media:clip1"], true),
    ["media:clip1", "gopro"],
  );
});

test("preserves order within each group and only swaps the groups", () => {
  const fixed = ["screen", "gopro"];
  const media = ["media:a", "media:b"];
  assert.deepEqual(orderSceneDrawables(fixed, media, false), [
    "screen",
    "gopro",
    "media:a",
    "media:b",
  ]);
  assert.deepEqual(orderSceneDrawables(fixed, media, true), [
    "media:a",
    "media:b",
    "screen",
    "gopro",
  ]);
});

test("handles empty groups", () => {
  assert.deepEqual(orderSceneDrawables([], [], false), []);
  assert.deepEqual(orderSceneDrawables([], [], true), []);
  assert.deepEqual(orderSceneDrawables(["gopro"], [], true), ["gopro"]);
  assert.deepEqual(orderSceneDrawables([], ["media:a"], false), ["media:a"]);
});

test("does not mutate the input arrays", () => {
  const fixed = ["gopro"];
  const media = ["media:a"];
  orderSceneDrawables(fixed, media, true);
  assert.deepEqual(fixed, ["gopro"]);
  assert.deepEqual(media, ["media:a"]);
});