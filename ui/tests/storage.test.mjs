import test from "node:test";
import assert from "node:assert/strict";
import {
  loadSaveFolder,
  normalizeSaveFolder,
  planMediaSave,
  saveSaveFolder,
  SAVE_FOLDER_KEY,
} from "../src/features/storage/index.ts";

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
}

test("normalizeSaveFolder trims and treats blank as default", () => {
  assert.equal(normalizeSaveFolder(null), null);
  assert.equal(normalizeSaveFolder(undefined), null);
  assert.equal(normalizeSaveFolder(""), null);
  assert.equal(normalizeSaveFolder("   "), null);
  assert.equal(normalizeSaveFolder("  D:\\Media  "), "D:\\Media");
});

test("planMediaSave routes to Downloads when no folder, invoke when set", () => {
  assert.deepEqual(planMediaSave(null), { mode: "download" });
  assert.deepEqual(planMediaSave("  "), { mode: "download" });
  assert.deepEqual(planMediaSave("D:\\Media"), { mode: "invoke", folder: "D:\\Media" });
});

test("load/save round-trips through storage", () => {
  const storage = fakeStorage();
  assert.equal(loadSaveFolder(storage), null);
  saveSaveFolder(storage, "C:\\\\Users\\\\lemik\\\\Videos");
  assert.equal(loadSaveFolder(storage), "C:\\\\Users\\\\lemik\\\\Videos");
  assert.equal(storage.getItem(SAVE_FOLDER_KEY), "C:\\\\Users\\\\lemik\\\\Videos");
});

test("saving null clears the custom folder", () => {
  const storage = fakeStorage({ [SAVE_FOLDER_KEY]: "D:\\Media" });
  saveSaveFolder(storage, null);
  assert.equal(loadSaveFolder(storage), null);
});

test("storage failures never throw", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(loadSaveFolder(broken), null);
  saveSaveFolder(broken, "D:\\Media"); // must not throw
});
