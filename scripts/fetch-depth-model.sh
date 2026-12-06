#!/usr/bin/env bash
# Downloads Depth Anything V2 Small (fp16 ONNX, Apache-2.0) into assets/models/.
# The app serves it from its own origin, so it never contacts Hugging Face at runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=onnx-community/depth-anything-v2-small
# Pinned revision, so a re-download always gets the same file.
REV=4472b7362082ad9968fee890ca0f1e5aca36b93d
OUT=assets/models/depth-anything-v2-small-fp16.onnx
if [[ -f "$OUT" ]]; then
  echo "$OUT already present"
  exit 0
fi
mkdir -p assets/models
curl -fL --retry 3 -o "$OUT.part" "https://huggingface.co/$REPO/resolve/$REV/onnx/model_fp16.onnx"
mv "$OUT.part" "$OUT"
ls -lh "$OUT"
