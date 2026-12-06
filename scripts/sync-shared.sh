#!/usr/bin/env bash
# Copies the shared image pipeline (src/lib) and its tests from the Electron
# app, so both keep the same rendering, masks, depth and colour code. Web-only
# modules (depth-onnx.js, limits.js) live only here and aren't touched.
# Usage: scripts/sync-shared.sh [path/to/electron/photo-editor]
set -euo pipefail
cd "$(dirname "$0")/.."
ELECTRON=${1:-../../Electron/photo-editor}
[[ -d "$ELECTRON/src/lib" ]] || { echo "Electron app not found at $ELECTRON" >&2; exit 1; }
for f in "$ELECTRON"/src/lib/*.js; do cp "$f" src/lib/; done
for t in mask presets bokeh depth manual film geometry; do cp "$ELECTRON/tests/$t.test.js" tests/; done
cp "$ELECTRON"/assets/models/*.tflite assets/models/
echo "Synced src/lib, tests and MediaPipe models from $ELECTRON"
echo "renderer.js, styles.css and index.html are adapted for the web: merge changes to those by hand."
