// Copies the MediaPipe tasks-vision wasm loader into ui/public/mediapipe/wasm
// so the app can serve it offline (no CDN at runtime). The output is derived
// from node_modules, so it is gitignored; the small .tflite model under
// ui/public/mediapipe/models/ IS committed.
//
// Runs automatically via the "postinstall" npm script.

import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const uiRoot = dirname(dirname(fileURLToPath(import.meta.url))); // ui/
const srcDir = join(uiRoot, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const destDir = join(uiRoot, "public", "mediapipe", "wasm");

const files = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"];

mkdirSync(destDir, { recursive: true });

let copied = 0;
let cached = 0;
for (const file of files) {
  const src = join(srcDir, file);
  const dest = join(destDir, file);
  if (!existsSync(src)) {
    console.error(`[mediapipe] missing ${src} — run "npm install" first`);
    process.exit(1);
  }
  if (existsSync(dest) && statSync(dest).size === statSync(src).size) {
    cached++;
    continue;
  }
  copyFileSync(src, dest);
  copied++;
}

console.log(
  `[mediapipe] wasm loader ready in public/mediapipe/wasm (${cached} cached, ${copied} copied)`
);