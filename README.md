# Photo Editor for iPhone (web app)

The [Photo Editor](../../Electron/photo-editor) desktop app as a static web app
you install from Safari (a PWA), following
[`docs/mobile-web-plan.md`](../../Electron/photo-editor/docs/mobile-web-plan.md)
in the Electron repo. Photos are decoded, edited and encoded on the phone and
never uploaded. There is no backend.

Target: iPhone on iOS 26 or later (Safari 26: WebGPU, WebGL2 on
`OffscreenCanvas`). Desktop Chrome or Safari 26 work for development. Older
browsers get a "needs iOS 26 or later" screen.

## Commands

```bash
pnpm install
pnpm fetch-model   # Depth Anything V2 Small, fp16 ONNX (~47 MB), into assets/models/
pnpm dev           # http://localhost:8080, serves the source directly
pnpm test          # shared libraries + web platform tests
pnpm build         # static site in dist-web/
pnpm preview       # serves dist-web at http://localhost:8081 (add ?sw to test offline)
```

`?skip-check` opens the editor in a browser without WebGPU (depth won't work).

### Testing on an iPhone

Service workers and the share sheet need HTTPS, so a phone loading
`http://192.168.x.x` won't do. Run `pnpm preview`, then a temporary tunnel such
as `cloudflared tunnel --url http://localhost:8081`, and open the HTTPS address
in Safari. Debug from the Mac with Safari's Develop menu over USB.

## How it relates to the Electron app

- `src/lib/` is the Electron app's image pipeline, unchanged (rendering, bokeh,
  film looks, masks, geometry, depth maths, presets). `pnpm sync-shared` copies
  it, its tests and the MediaPipe models from `../../Electron/photo-editor`.
- `src/renderer.js`, `src/styles.css` and `index.html` started as the Electron
  renderer and are adapted for the web. The renderer still runs in Electron: it
  uses `window.electronAPI` when present and reads `api.capabilities` (with
  desktop defaults), so these changes can be merged back.
- `src/platform/web.js` stands in for `electronAPI`: file picker, depth worker,
  presets in `localStorage` (same keys and shape as `settings.json`), and
  export through the share sheet (phone) or a download (computer).

Web-only modules:

| File | What it does |
|---|---|
| `src/boot.js` | Feature check, then loads the editor; service worker, `storage.persist()`, install hint |
| `src/platform/web.js`, `web-presets.js` | The platform layer |
| `src/workers/depth-worker.js` | ONNX Runtime Web on WebGPU, in a worker that's terminated after each estimate |
| `src/lib/depth-onnx.js` | Model input prepared like the Mac's Core ML helper (518 × 392 frame, portrait photos turned clockwise and back), ImageNet normalisation, output shape |
| `src/lib/limits.js` | Downscaling sources to Safari's 16.7 MP canvas cap and the GPU's texture size |
| `src/sw.js` | Service worker: precaches the shell, caches models and WASM on first use |

## What the phone layout changes

- Under 760 px wide: Open top left, Compare and Share top right, the photo in
  the middle, and the five sections as tabs along the bottom (one open at a
  time). Wider (including a phone turned sideways) keeps the desktop sidebar.
- Touch: two-finger pinch-zoom and pan (a second finger cancels a brush stroke
  or crop drag the first one started); one finger pans a zoomed-in photo with
  the Select tool; larger hit targets for crop handles, buttons and sliders;
  double-tap a slider name to reset it.
- No modifier keys on a phone, so Select has New / Add / Remove, and Crop has
  a Cancel button. Keyboard hints only show with a mouse.
- Export encodes first, then opens the share sheet ("Save Image" puts it in
  Photos). If encoding took too long for Safari to count the tap, a Share
  button in the message finishes it.

## Deploying

`.github/workflows/deploy.yml` tests, fetches the model, builds and publishes
`dist-web` to GitHub Pages (files up to 100 MB; the depth model is 47 MB and
ONNX Runtime's WASM 29 MB, so Cloudflare Pages' 25 MiB cap rules it out).

## Not done yet

- Phase 0 measurements on a real iPhone 11 (depth time, peak memory, MediaPipe
  GPU delegate, `EXT_color_buffer_float`). Only desktop Chrome has been tested.
- Depth agreement test against the Mac app's Core ML maps (`onnxruntime-node`
  plus fixtures from `photo-helper depth`).
- Optional EXIF carry-over into exported JPEGs.
