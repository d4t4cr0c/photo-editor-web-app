#!/usr/bin/env bash
# Builds the static site into dist-web/: the page, src/, the models, and just
# the runtime files needed from MediaPipe and ONNX Runtime Web, keeping the
# same relative layout so imports resolve unchanged. No bundler.
#
# With a language (./scripts/build-web.sh es) it builds dist-web-es/ instead,
# translated by scripts/localize.mjs from locales/es.mjs.
set -euo pipefail
cd "$(dirname "$0")/.."
LANG_CODE="${1:-}"
OUT=dist-web${LANG_CODE:+-$LANG_CODE}
MP=node_modules/@mediapipe/tasks-vision
ORT=node_modules/onnxruntime-web/dist
DEPTH_MODEL=assets/models/depth-anything-v2-small-fp16.onnx

[[ -d node_modules ]] || { echo "Run pnpm install first." >&2; exit 1; }
if [[ ! -f "$DEPTH_MODEL" ]]; then
  echo "warning: $DEPTH_MODEL is missing (run pnpm fetch-model); depth blur won't work." >&2
fi
[[ -f assets/icon/icon-192.png ]] || ./scripts/make-icons.sh

rm -rf "$OUT"
mkdir -p "$OUT/assets/models" "$OUT/assets/icon" "$OUT/$MP/wasm" "$OUT/$ORT"

cp index.html manifest.webmanifest "$OUT/"
rsync -a --exclude sw.js src/ "$OUT/src/"
cp assets/models/*.tflite "$OUT/assets/models/"
[[ -f "$DEPTH_MODEL" ]] && cp "$DEPTH_MODEL" "$OUT/assets/models/"
cp assets/icon/icon-192.png assets/icon/icon-512.png assets/icon/apple-touch-icon.png assets/icon/icon-maskable-512.png "$OUT/assets/icon/"
cp "$MP/vision_bundle.mjs" "$OUT/$MP/"
cp "$MP/wasm/vision_wasm_internal.js" "$MP/wasm/vision_wasm_internal.wasm" "$OUT/$MP/wasm/"
cp "$ORT/ort.webgpu.min.mjs" "$ORT/ort-wasm-simd-threaded.asyncify.mjs" "$ORT/ort-wasm-simd-threaded.asyncify.wasm" "$OUT/$ORT/"
touch "$OUT/.nojekyll" # GitHub Pages: serve everything as is
[[ -n "$LANG_CODE" ]] && node scripts/localize.mjs "$OUT" "$LANG_CODE"

# Service worker: precache the shell; version the caches by content.
node --input-type=module - "$OUT" <<'JS'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
const out = process.argv[2];
const HEAVY = /\.(onnx|tflite|wasm)$|\/wasm\/|ort-wasm/;
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else files.push(relative(out, path).split('\\').join('/'));
  }
})(out);
const hash = (list) => {
  const h = createHash('sha256');
  for (const f of list.sort()) h.update(f).update(readFileSync(join(out, f)));
  return h.digest('hex').slice(0, 12);
};
const heavy = files.filter((f) => HEAVY.test('/' + f));
const shell = files.filter((f) => !HEAVY.test('/' + f) && !f.startsWith('.') && f !== 'sw.js');
const urls = ['./', ...shell.filter((f) => f !== 'index.html').map((f) => `./${f}`)];
const sw = readFileSync('src/sw.js', 'utf8')
  .replace('__VERSION__', hash(shell))
  .replace('__MODELS_VERSION__', hash(heavy))
  .replace('__SHELL__', JSON.stringify(urls, null, 2));
writeFileSync(join(out, 'sw.js'), sw);
console.log(`sw.js: ${urls.length} shell files precached, ${heavy.length} model/runtime files cached on use`);
JS
du -sh "$OUT"
