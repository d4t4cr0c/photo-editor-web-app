#!/usr/bin/env bash
# Web app icons (macOS `sips`). icon.png is the macOS-shaped icon (squircle with
# transparent margin), used where browsers show it as is. iOS and Android cut
# their own shape, so the Home Screen and maskable icons use the full-bleed
# square artwork instead (otherwise the margin shows as a black border).
set -euo pipefail
cd "$(dirname "$0")/../assets/icon"
sips -z 192 192 icon.png --out icon-192.png >/dev/null
sips -z 512 512 icon.png --out icon-512.png >/dev/null
sips -s format png -z 180 180 artwork.jpg --out apple-touch-icon.png >/dev/null
sips -s format png -z 512 512 artwork.jpg --out icon-maskable-512.png >/dev/null
ls -l icon-192.png icon-512.png apple-touch-icon.png icon-maskable-512.png
