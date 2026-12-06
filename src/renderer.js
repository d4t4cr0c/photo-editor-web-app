import {
  guidedFilter,
  luminance,
  shapeMask,
  combineMasks,
  strokeSegment,
  applyPaint,
  hasPaint,
  clearPaintUnder,
} from './lib/mask.js';
import {
  drawScaled,
  matteToCanvas,
  renderLensBlur,
  renderDepthLensBlur,
  renderMatteOverlay,
  makeGlow,
  renderFilm,
} from './lib/render.js';
import {
  analyzeImage,
  describeAnalysis,
  selectCorrections,
  buildLut,
  blendLuts,
  makeGrain,
  MANUAL_DEFAULTS,
  isManualIdentity,
  manualPre,
  manualToneCurve,
  hasLocalTone,
  manualBeforeLocal,
  localToneBase,
  gradePixels,
  LOCAL_TONE_MAX,
} from './lib/film.js';
import { FilmGL } from './lib/gl.js';
import { LensBlurGL } from './lib/bokeh.js';
import { prepareDepth, focusDepth, circleOfConfusion, FOREGROUND_MAX } from './lib/depth.js';
import { LOOKS, findLook } from './lib/looks.js';
import { sanitizeValues, matchingPreset, findPreset, cleanName } from './lib/presets.js';
import { warmUp, detectSubject, segmentAtPoint, releaseTasks } from './lib/segmenter.js';
import {
  IDENTITY,
  isIdentity,
  frameSize,
  outputSize,
  geometryMatrix,
  multiply,
  invert,
  apply,
  cropAspect,
  cropAround,
  rotateQuarter,
  flip,
  setAngle,
  dragCrop,
  snapCrop,
  sourceRegion,
} from './lib/geometry.js';
import { fitWithinLimits } from './lib/limits.js';

// Electron's preload provides `electronAPI`; in a browser the web platform layer
// stands in for it with the same methods (see platform/web.js).
const api = window.electronAPI ?? (await import('./platform/web.js')).default;
// What this platform can do. The defaults describe the desktop app.
const caps = {
  saveBack: true,
  saveToPhotos: 'native', // 'native' (PhotoKit) or 'share' (the share sheet, same as Export)
  menus: true, // an app menu provides ⌘O, ⌘S, zoom…
  dragDrop: true,
  depthInput: 'png', // estimateDepth takes PNG bytes ('png') or the working canvas ('canvas')
  exportMode: 'dialog', // 'dialog' (save dialog), 'share' (share sheet) or 'download'
  maxCanvasArea: Infinity, // largest canvas the browser allows (Safari on iOS: ~16.7 MP)
  ...api.capabilities,
};
// Touch screen: hints and statuses say "tap", and there are no modifier keys.
const touchUI = matchMedia('(pointer: coarse)').matches;
const CLICK = touchUI ? 'Tap' : 'Click';
// Matches the CSS breakpoint where the sidebar becomes bottom tabs.
const phoneLayout = matchMedia('(max-width: 760px)');
const TAB_KEY = 'activeTab'; // the phone layout's open section
const click = touchUI ? 'tap' : 'click';

// Segmentation and matte refinement run at this resolution (long side).
const WORK_MAX = 1536;
// Preview never renders larger than this (long side, device pixels).
const PREVIEW_MAX = 2400;
// When cropped in, the photo behind the crop renders at most this large (long side).
const PREVIEW_SOURCE_MAX = 4096;
// Fill for the corners a straightened photo leaves while the crop tool shows the whole frame.
const CROP_EMPTY = '#0c0d0f';
// How close (CSS px) the pointer must be to a crop edge to drag it: a mouse, then a finger (~44 px target).
const CROP_HANDLE_HIT = 12;
const CROP_HANDLE_HIT_TOUCH = 22;
// A touch that moves further than this (CSS px) is a drag, not a tap.
const TAP_SLOP = 8;
// Zoom levels are device pixels per photo pixel (1 = 100 %, every photo pixel on its own screen pixel).
const ZOOM_MAX = 8;
// Where ⌘+ and ⌘− stop; zooming out past the smallest goes back to fitting the window.
const ZOOM_STEPS = [0.125, 0.25, 0.5, 1, 2, 4, 8];
// Zoomed in, the photo renders at most this large (long side), so fine detail is really there.
const ZOOM_SOURCE_MAX = 8192;
// How long zooming must pause before the photo re-renders at the new magnification (ms).
const ZOOM_SETTLE_MS = 180;
// Above this zoom the photo's pixels are shown crisp instead of smoothed.
const ZOOM_PIXELATED = 3;
const MAX_UNDO = 30;
// Brush radius at size 100, as a fraction of the image's long side.
const BRUSH_MAX_RADIUS = 0.15;
const STROKE_ADD_COLOR = 'rgba(80, 220, 140, 0.5)';
const STROKE_ERASE_COLOR = 'rgba(255, 95, 95, 0.5)';
// Looks store halation as a subtle 0–0.1 value; this maps it to glow opacity.
const HALATION_GAIN = 8;
const GRAIN_SEED = 1;
const BLUR_OFF_STATUS = 'Turn on Blur background or Blur foreground to select a subject.';

const $ = (id) => document.getElementById(id);
const els = {
  viewport: $('viewport'),
  dropzone: $('dropzone'),
  stage: $('stage'),
  canvas: $('canvas'),
  overlay: $('overlay'),
  toolSelect: $('tool-select'),
  toolBrush: $('tool-brush'),
  selectOptions: $('select-options'),
  brushOptions: $('brush-options'),
  brushAdd: $('brush-add'),
  brushErase: $('brush-erase'),
  brushSize: $('brush-size'),
  brushBar: $('brush-bar'),
  barAdd: $('bar-add'),
  barErase: $('bar-erase'),
  barSize: $('bar-size'),
  barMask: $('bar-mask'),
  blurBarBg: $('blur-bar-bg'),
  blurBarFg: $('blur-bar-fg'),
  barStrength: $('bar-strength'),
  barForeground: $('bar-foreground'),
  barCompare: $('bar-compare'),
  brushSizeValue: $('brush-size-value'),
  busy: $('busy'),
  busyText: $('busy-text'),
  open: $('open'),
  openEmpty: $('open-empty'),
  status: $('subject-status'),
  autoDetect: $('auto-detect'),
  undo: $('undo'),
  undoTop: $('undo-top'),
  showMask: $('show-mask'),
  strength: $('strength'),
  strengthValue: $('strength-value'),
  softness: $('softness'),
  softnessValue: $('softness-value'),
  blurEnabled: $('blur-enabled'),
  blurForeground: $('blur-foreground'),
  foreground: $('foreground'),
  foregroundValue: $('foreground-value'),
  falloff: $('falloff'),
  falloffValue: $('falloff-value'),
  showBlurMap: $('show-blur-map'),
  bokehCircle: $('bokeh-circle'),
  bokehHexagon: $('bokeh-hexagon'),
  bokehHighlights: $('bokeh-highlights'),
  bokehHighlightsValue: $('bokeh-highlights-value'),
  autoExposure: $('auto-exposure'),
  autoWb: $('auto-wb'),
  autoSummary: $('auto-summary'),
  looks: $('looks'),
  lookDescription: $('look-description'),
  lookStrength: $('look-strength'),
  lookStrengthValue: $('look-strength-value'),
  grain: $('grain'),
  grainValue: $('grain-value'),
  manualSliders: $('manual-sliders'),
  manualReset: $('manual-reset'),
  compare: $('compare'),
  export: $('export'),
  saveToPhotos: $('save-to-photos'),
  handover: $('handover'),
  handoverText: $('handover-text'),
  saveBack: $('save-back'),
  toast: $('toast'),
  toastText: $('toast-text'),
  toastAction: $('toast-action'),
  pickReplace: $('pick-replace'),
  pickAdd: $('pick-add'),
  pickSubtract: $('pick-subtract'),
  cropEdit: $('crop-edit'),
  cropCancel: $('crop-cancel'),
  cropAspect: $('crop-aspect'),
  cropOrientation: $('crop-orientation'),
  angle: $('angle'),
  angleValue: $('angle-value'),
  rotateLeft: $('rotate-left'),
  rotateRight: $('rotate-right'),
  flipH: $('flip-h'),
  flipV: $('flip-v'),
  geometryReset: $('geometry-reset'),
  zoomBar: $('zoom-bar'),
  zoomIn: $('zoom-in'),
  zoomOut: $('zoom-out'),
  zoomLevel: $('zoom-level'),
};

const state = {
  source: null, // ImageBitmap, full resolution (or reduced to the browser's limits, see reducedFrom)
  reducedFrom: null, // [w, h] of the original when it was too large for this browser
  fileName: '',
  work: null, // OffscreenCanvas at WORK_MAX
  guide: null, // luminance of `work`
  mask: null, // subject probability at work resolution (before refinement)
  refined: null, // edge-aware refined mask
  paint: null, // Int8Array brush edits at work resolution (see mask.js)
  matteCanvas: null, // final matte, alpha channel
  matteVersion: 0, // bumped whenever matteCanvas changes (render cache key)
  detectedFor: -1, // loadToken of the photo auto-detect last ran on
  matte: null, // Float32 subject matte at work resolution (what matteCanvas shows)
  depth: null, // estimated depth at work resolution (larger = closer), see depth.js
  depthFor: -1, // loadToken depth was estimated for
  depthVersion: 0,
  focusMask: null, // what the camera is focused on: the person, or what was clicked
  subjectMask: null, // what is surely the subject (people, clicked objects): sharp at any depth
  focusVersion: 0,
  analysis: null, // auto measurements: white balance of the whole photo, exposure of the cropped area
  wholeAnalysis: null, // auto measurements of the whole photo
  analysisKey: null, // which area `analysis` measured
  analysisVersion: 0,
  lookId: null,
  handedOver: null, // { name, fromPhotos, canSaveBack } when opened by another app
  bokehShape: 'circle',
  manual: { ...MANUAL_DEFAULTS },
  history: [], // [{ mask, paint }]
  tool: 'select', // 'select' | 'brush'
  pickMode: 'replace', // what a click with the select tool does: 'replace' | 'add' | 'subtract'
  brushErase: false,
  altDown: false,
  stroke: null, // { points: [[x, y], …] normalised, erase, last: [wx, wy] }
  cursor: null, // [x, y] normalised pointer position over the photo
  sizePreview: false, // brush shown mid-photo while its size changes
  comparing: false,
  geom: freshGeometry(), // crop, rotate, straighten, flip (see geometry.js); applied last
  cropAuto: true, // the crop is the automatic one (whole photo, or the largest that fits when straightened)
  cropPortrait: false, // a locked aspect ratio is used upright (taller than wide)
  cropping: false, // the crop tool is showing the whole frame with the crop rectangle
  cropSnapshot: null, // what Esc goes back to
  cropDrag: null, // { handle, start, x0, y0, width, height }
  angleBase: null, // the crop when the Straighten slider started moving
  // scale: CSS px per view px, or null to fit the window; (cx, cy): view point at the centre, normalised.
  zoom: { scale: null, cx: 0.5, cy: 0.5 },
  layout: null, // where the view is on screen, from updateLayout()
  rendered: null, // { rw, rh, scale, layers } the photo as last rendered, drawn by drawView()
  pointer: null, // { clientX, clientY } last pointer position over the photo
  panDrag: null, // { x, y } middle-button drag in progress
  busyCount: 0,
  loadToken: 0,
};

// ---------- Busy / status ----------

// The step in progress, saved until it finishes. If the browser ends the page
// mid-step (Safari on iPhone does when memory runs out, then reloads it), the
// next launch finds it still there and says what was running.
const BUSY_STEP_KEY = 'busyStep';

function rememberBusyStep(text) {
  try {
    if (text) localStorage.setItem(BUSY_STEP_KEY, text);
    else localStorage.removeItem(BUSY_STEP_KEY);
  } catch {
    // storage full or unavailable: only the diagnostic is lost
  }
}

function reportInterruptedStep() {
  const step = localStorage.getItem(BUSY_STEP_KEY);
  if (!step) return;
  rememberBusyStep(null);
  console.warn(`The last session ended during: ${step}`);
  // Depth is optional: after it brought the page down, leave it off on this
  // device (the background still blurs, by the subject outline) until asked again.
  if (Object.values(DEPTH_STEPS).includes(step)) setDepthOff(step);
  showToast(`Last time, the browser closed Photo Editor during “${step.replace(/…$/, '')}”, most likely because it ran out of memory.`, {
    error: true,
    duration: 10000,
  });
}

/** Changes what the busy spinner says (and the step remembered for crash reports). */
function setBusyText(text) {
  if (state.busyCount === 0) return;
  els.busyText.textContent = text;
  rememberBusyStep(text);
}

// Leaving the page normally mid-step isn't a crash.
window.addEventListener('pagehide', () => rememberBusyStep(null));

async function withBusy(text, fn) {
  state.busyCount++;
  els.busyText.textContent = text;
  rememberBusyStep(text);
  els.busy.hidden = false;
  updateControls();
  // Give the spinner a chance to paint before heavy synchronous work starts.
  // (Not requestAnimationFrame: it never fires while the window is hidden or
  // covered, which would stall the work until the user brings it back.)
  await new Promise((r) => setTimeout(r, 32));
  try {
    return await fn();
  } finally {
    state.busyCount--;
    if (state.busyCount === 0) {
      els.busy.hidden = true;
      rememberBusyStep(null);
    }
    updateControls();
  }
}

function setStatus(text, warn = false) {
  els.status.textContent = text;
  els.status.classList.toggle('warn', warn);
}

// Background and foreground blur are independent; either one needs a subject.
function backgroundBlurOn() {
  return !!state.source && els.blurEnabled.checked;
}

function foregroundBlurOn() {
  return !!state.source && els.blurForeground.checked && !!lens;
}

/** Any blur on: the subject tools are active and the subject is detected. */
function blurOn() {
  return backgroundBlurOn() || foregroundBlurOn();
}

function updateControls() {
  const hasImage = !!state.source;
  const idle = state.busyCount === 0;
  const blur = blurOn();
  els.blurEnabled.disabled = !hasImage;
  els.blurForeground.disabled = !hasImage || !lens;
  els.autoDetect.disabled = !blur || !idle;
  els.undo.disabled = !blur || !idle || state.history.length === 0;
  els.undoTop.disabled = els.undo.disabled;
  els.toolSelect.disabled = !blur;
  els.toolBrush.disabled = !blur;
  for (const b of [els.pickReplace, els.pickAdd, els.pickSubtract]) b.disabled = !blur;
  els.showMask.disabled = !blur;
  els.barMask.disabled = !blur;
  els.strength.disabled = !backgroundBlurOn();
  els.foreground.disabled = !foregroundBlurOn();
  // The blur bars over the photo mirror the panel's strengths (presets set those too).
  els.barStrength.disabled = els.strength.disabled;
  els.barForeground.disabled = els.foreground.disabled;
  els.barStrength.value = els.strength.value;
  els.barForeground.value = els.foreground.value;
  document.querySelector('.app').classList.toggle('has-photo', hasImage); // shows the blur bars
  els.softness.disabled = !blur;
  els.falloff.disabled = !blur || !lens;
  els.showBlurMap.disabled = !blur || !lens;
  els.bokehCircle.disabled = !blur || !lens;
  els.bokehHexagon.disabled = !blur || !lens;
  els.bokehHighlights.disabled = !blur || !lens;
  els.stage.classList.toggle('no-pick', !blur);
  els.compare.disabled = !hasImage;
  els.barCompare.disabled = !hasImage;
  els.autoExposure.disabled = !hasImage;
  els.autoWb.disabled = !hasImage;
  els.lookStrength.disabled = !hasImage || !state.lookId;
  els.grain.disabled = !hasImage;
  for (const b of els.looks.children) b.disabled = !hasImage;
  for (const input of els.manualSliders.querySelectorAll('input')) input.disabled = !hasImage;
  els.manualReset.disabled = !hasImage || isManualIdentity(state.manual);
  updateGeometryControls();
  updatePresetBars();
  els.export.disabled = !hasImage || !idle;
  els.saveToPhotos.disabled = !hasImage || !idle;
  els.saveBack.disabled = !hasImage || !idle;
}

// ---------- Loading ----------

async function loadBlob(blob, name) {
  let bitmap;
  let reducedFrom = null;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    // Too large for this browser's canvases or the GPU: work on the largest copy that fits.
    const fit = fitWithinLimits(bitmap.width, bitmap.height, { maxArea: caps.maxCanvasArea, maxSide: maxTextureSide() });
    if (fit.reduced) {
      reducedFrom = [bitmap.width, bitmap.height];
      const scaled = drawScaled(bitmap, fit.width, fit.height).transferToImageBitmap();
      bitmap.close();
      bitmap = scaled;
    }
  } catch (err) {
    console.error(err);
    bitmap?.close?.();
    setStatus(`Couldn't read "${name}" as an image.`, true);
    showToast(`Couldn’t open “${name}”: this browser can’t read it as an image.`, { error: true, duration: 6000 });
    return;
  }

  const token = ++state.loadToken;
  state.source?.close();
  state.source = bitmap;
  state.reducedFrom = reducedFrom;
  state.fileName = name;
  state.mask = state.refined = state.matteCanvas = state.matte = null;
  state.depth = null;
  state.depthFor = -1;
  state.focusMask = state.subjectMask = null;
  state.history = [];
  state.stroke = null;
  resetGeometry({ silent: true }); // crop and rotation are per photo
  state.cropPortrait = bitmap.height > bitmap.width;
  state.zoom = { scale: null, cx: 0.5, cy: 0.5 };
  state.rendered = null;
  previewCaches.clear();

  const scale = Math.min(1, WORK_MAX / Math.max(bitmap.width, bitmap.height));
  const ww = Math.round(bitmap.width * scale);
  const wh = Math.round(bitmap.height * scale);
  state.work = drawScaled(bitmap, ww, wh);
  const workPixels = state.work.getContext('2d').getImageData(0, 0, ww, wh).data;
  state.guide = luminance(workPixels, ww, wh);
  state.paint = new Int8Array(ww * wh);
  state.wholeAnalysis = analyzeImage(workPixels, ww, wh);
  state.analysisKey = null;
  measureCrop();
  resetManual({ silent: true }); // adjustments are per photo

  els.dropzone.hidden = true;
  els.stage.hidden = false;
  document.title = `${name} — Photo Editor`;
  updateControls();
  render();
  if (blurOn()) await runAutoDetect(token);
  else setStatus(BLUR_OFF_STATUS);
}

async function openViaDialog() {
  const file = await api.openImage();
  if (!file) return;
  if (!file.ok) {
    showToast(`Couldn’t open “${file.name}”: ${file.message}`, { error: true, duration: 6000 });
    return;
  }
  setHandedOver(null);
  await loadBlob(new Blob([file.data]), file.name);
}

// ---------- Photos handed over by other apps ----------
// Photos' "Edit With", Finder's "Open With" and the Dock icon open files here.
// Save (⌘S) then writes the edit back to that file, in its own format.

function setHandedOver(info) {
  state.handedOver = info;
  els.handover.hidden = !info;
  if (!info) return;
  els.saveBack.hidden = !info.canSaveBack;
  if (info.fromPhotos) {
    els.handoverText.textContent = 'Editing a photo from Photos. Click Save, then Save Changes in Photos.';
  } else if (info.canSaveBack) {
    els.handoverText.textContent = `Opened from another app. Save replaces “${info.name}”; Export keeps it.`;
  } else {
    els.handoverText.textContent = `Opened from another app. This format can’t be saved back; use Export.`;
  }
}

api.onOpenFile(async (image) => {
  if (!image.ok) {
    showToast(`Couldn’t open “${image.name}”: ${image.message}`, { error: true, duration: 6000 });
    return;
  }
  setHandedOver({ name: image.name, ...image.handedOver });
  await loadBlob(new Blob([image.data]), image.name);
});

async function saveBack() {
  if (!state.source || state.busyCount > 0 || !state.handedOver?.canSaveBack) return;
  try {
    const result = await withBusy('Saving…', async () => {
      const image = editedImage();
      // Lossless PNG; the helper encodes it once, in the original's format.
      const blob = await image.convertToBlob({ type: 'image/png' });
      return api.saveBack(new Uint8Array(await blob.arrayBuffer()));
    });
    if (result.ok) {
      showToast(result.fromPhotos ? 'Saved. In Photos, click Save Changes to keep the edit.' : `Saved “${result.name}”.`, {
        duration: result.fromPhotos ? 8000 : 3500,
      });
    } else if (result.error !== 'cancelled') {
      showToast(`Couldn’t save: ${result.message}`, { error: true, duration: 8000 });
    }
  } catch (err) {
    console.error(err);
    showToast(`Couldn’t save: ${err.message}`, { error: true, duration: 8000 });
  }
}

// ---------- Subject mask ----------

function pushHistory() {
  // Masks are never mutated once set, so entries can share them; paint is copied.
  state.history.push({ mask: state.mask, paint: state.paint.slice() });
  if (state.history.length > MAX_UNDO) state.history.shift();
  updateControls();
}

/**
 * Replaces the detected mask. `paint` is the brush layer to keep alongside it
 * (an empty layer starts over).
 */
function setMask(mask, paint) {
  if (state.mask || hasPaint(state.paint)) pushHistory();
  state.mask = mask;
  state.paint = paint;
  refineMask();
}

function refineMask() {
  if (state.mask) {
    const { width: w, height: h } = state.work;
    const radius = Math.max(2, Math.round(Math.max(w, h) / 160));
    state.refined = guidedFilter(state.guide, state.mask, w, h, radius, 1e-3);
  } else {
    state.refined = null;
  }
  rebuildMatte();
}

// ---------- Depth-aware blur ----------
// Depth is estimated once per photo (on-device, ~0.3 s after the first run) when
// background blur is on and "Blur foreground too" is ticked.

/** Blur follows estimated depth whenever any blur is on and the GPU renderer is available. */
function depthAware() {
  return blurOn() && !!lens;
}

/** Depth-aware blur is on and the depth map for this photo is ready. */
function depthActive() {
  return depthAware() && !!state.depth && !!state.matteCanvas && state.depthFor === state.loadToken;
}

/**
 * `mask` is what the camera focuses on; `subject` the part of the selection that
 * is surely the subject, kept sharp whatever its depth (null: none is).
 */
function setFocusMask(mask, subject) {
  state.focusMask = mask;
  state.subjectMask = subject;
  state.focusVersion++;
}

// What the spinner says during each part of a depth estimate (web), also the
// step remembered for crash reports.
const DEPTH_STEPS = {
  gpu: 'Starting depth estimation…',
  download: 'Loading the depth model…',
  prepare: 'Preparing the depth model…',
  run: 'Estimating depth…',
  result: 'Reading the depth map…',
};
// Set after depth estimation brought the page down: the step it was in.
const DEPTH_OFF_KEY = 'depthOff';

function setDepthOff(step) {
  try {
    if (step) localStorage.setItem(DEPTH_OFF_KEY, step);
    else localStorage.removeItem(DEPTH_OFF_KEY);
  } catch {
    // storage unavailable: depth stays on
  }
}

async function ensureDepth() {
  if (!depthAware() || !state.work || state.depthFor === state.loadToken) return;
  const token = state.loadToken;
  state.depthFor = token;
  if (localStorage.getItem(DEPTH_OFF_KEY)) {
    showToast('Depth estimation is off: it ran out of memory on this device. Blurring the background by the subject outline.', {
      duration: 12000,
      action: {
        label: 'Try Again',
        run: () => {
          setDepthOff(null);
          if (token !== state.loadToken) return;
          state.depthFor = -1;
          ensureDepth();
        },
      },
    });
    return;
  }
  try {
    const result = await withBusy(caps.depthInput === 'canvas' ? DEPTH_STEPS.gpu : 'Estimating depth…', async () => {
      if (caps.depthInput === 'canvas') {
        // On the web everything shares the tab's memory, which a phone keeps
        // tight: close the subject models (they reload when next needed) so the
        // depth model has room.
        await releaseTasks();
        return api.estimateDepth(state.work, (step) => setBusyText(DEPTH_STEPS[step] ?? DEPTH_STEPS.run));
      }
      const png = await state.work.convertToBlob({ type: 'image/png' });
      return api.estimateDepth(new Uint8Array(await png.arrayBuffer()));
    });
    if (token !== state.loadToken) return;
    if (!result.ok) throw new Error(result.message);
    const raw = new Float32Array(result.data.buffer, result.data.byteOffset, result.data.byteLength / 4);
    const { width: w, height: h } = state.work;
    state.depth = prepareDepth(raw, result.width, result.height, state.guide, w, h);
    state.depthVersion++;
    render();
  } catch (err) {
    console.error(err);
    if (token === state.loadToken) showToast(`Couldn’t estimate depth: ${err.message}. Blurring the background only.`, { error: true, duration: 6000 });
  }
}

const cocCache = {};

/** Signed blur map for the current depth, subject, focus and brush strokes (see depth.js). */
function currentCoc() {
  // Each side's Strength relative to the larger one (the renderer's full radius).
  const bg = backgroundBlurOn() ? Number(els.strength.value) : 0;
  const fg = foregroundBlurOn() ? Number(els.foreground.value) : 0;
  const top = Math.max(bg, fg, 1e-6);
  const background = bg / top;
  const foreground = (fg / top) * FOREGROUND_MAX;
  const falloff = Number(els.falloff.value) / 100;
  const key = `${state.loadToken}|${state.depthVersion}|${state.matteVersion}|${state.focusVersion}|${background}|${foreground}|${falloff}`;
  return cached(cocCache, key, () => {
    const { width: w, height: h } = state.work;
    // Brush strokes refine the depth: Add keeps areas sharp, Erase makes them blur.
    const sharp = new Float32Array(state.paint.length);
    const blur = new Float32Array(state.paint.length);
    for (let i = 0; i < sharp.length; i++) {
      if (state.paint[i] > 0) sharp[i] = state.paint[i] / 127;
      else if (state.paint[i] < 0) blur[i] = -state.paint[i] / 127;
    }
    const focus = focusDepth(state.depth, state.focusMask ?? state.matte, w, h);
    const subject = state.subjectMask;
    return { data: circleOfConfusion(state.depth, state.matte, focus, { background, foreground, falloff, sharp, subject, blur }), w, h };
  });
}

const blurMapCache = {};

/** Colour overlay of the blur map: blue behind the subject, orange in front, clear in focus. */
function blurMapOverlay(coc) {
  return cached(blurMapCache, coc, () => {
    const canvas = new OffscreenCanvas(coc.w, coc.h);
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(coc.w, coc.h);
    for (let i = 0, p = 0; i < coc.data.length; i++, p += 4) {
      const c = coc.data[i];
      const a = Math.min(1, Math.abs(c) / (c < 0 ? FOREGROUND_MAX : 1));
      img.data.set(c < 0 ? [255, 150, 40] : [60, 130, 255], p);
      img.data[p + 3] = Math.round(Math.sqrt(a) * 200);
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  });
}

function rebuildMatte() {
  if (!state.work) return;
  if (!state.refined && !hasPaint(state.paint)) {
    state.matteCanvas = null; // nothing selected yet: show the photo unblurred
    state.matte = null;
  } else {
    const { width: w, height: h } = state.work;
    const softness = Number(els.softness.value) / 100;
    const combined = applyPaint(state.refined, state.paint);
    state.matte = shapeMask(combined, w, h, softness);
    state.matteCanvas = matteToCanvas(state.matte, w, h);
  }
  state.matteVersion++;
  render();
}

async function runAutoDetect(token = state.loadToken) {
  state.detectedFor = token;
  setStatus('Detecting subject…');
  try {
    const { mask, found, people } = await withBusy('Detecting subject…', () => detectSubject(state.work));
    if (token !== state.loadToken) return;
    if (found) {
      // Focus on the people when there are any; detected objects may sit in front of them.
      // The person model is reliable enough to keep people sharp at any depth; what
      // DeepLab finds may include things that aren't the subject (a table in front).
      setFocusMask(people ?? mask, people ?? null);
      setMask(mask, new Int8Array(state.paint.length));
      ensureDepth();
    }
    if (!blurOn()) {
      setStatus(BLUR_OFF_STATUS); // turned off while detecting; keep the result for later
    } else if (found) {
      setStatus(`Subject detected. ${CLICK} the photo to adjust.`);
    } else {
      // Leave the current selection (if any) alone rather than blurring everything.
      setStatus(`No clear subject found — ${click} on the subject to select it.`, true);
    }
  } catch (err) {
    console.error(err);
    if (token === state.loadToken) setStatus(`Detection failed: ${err.message}`, true);
  }
}

/**
 * Pointer position as a normalised point in the view ([0, 1] across the whole
 * view, not just the zoomed-in part the canvas shows).
 */
function eventToView(event) {
  const rect = els.canvas.getBoundingClientRect();
  const L = state.layout;
  const fx = (event.clientX - rect.left) / rect.width;
  const fy = (event.clientY - rect.top) / rect.height;
  if (!L) return [fx, fy];
  return [(L.x0 + fx * L.visW) / L.vw, (L.y0 + fy * L.visH) / L.vh];
}

/** A point in the view (cropped, rotated…) as a normalised position in the original photo. */
function viewToSource([u, v]) {
  const [sw, sh] = sourceSize();
  const [vw, vh] = viewSize();
  const [x, y] = apply(invert(viewMatrix()), u * vw, v * vh);
  return [x / sw, y / sh];
}

/**
 * Whether taps on the photo edit the subject (select or brush). On a phone that
 * is only in the Subject section; elsewhere every section is in view at once.
 */
function subjectSectionShowing() {
  return !phoneLayout.matches || document.querySelector('.app').dataset.tab === 'subject';
}

async function pickAt(event) {
  if (state.tool !== 'select' || !blurOn() || state.busyCount > 0 || state.cropping || !subjectSectionShowing()) return;
  const [x, y] = viewToSource(eventToView(event));
  if (x < 0 || x > 1 || y < 0 || y > 1) return;

  // Shift and ⌥ override the selection mode (there are no modifier keys on a phone).
  const mode = event.shiftKey ? 'add' : event.altKey ? 'subtract' : state.pickMode;
  const token = state.loadToken;
  try {
    const picked = await withBusy('Selecting…', () => segmentAtPoint(state.work, x, y));
    if (token !== state.loadToken) return;
    const paint =
      mode === 'replace' ? new Int8Array(state.paint.length) : clearPaintUnder(state.paint, picked, mode);
    if (mode === 'replace') setFocusMask(picked, picked);
    else if (mode === 'add') setFocusMask(combineMasks(state.focusMask, picked, 'add'), combineMasks(state.subjectMask, picked, 'add'));
    setMask(combineMasks(state.mask, picked, mode), paint);
    ensureDepth();
    const verb = { replace: 'Selected', add: 'Added to', subtract: 'Removed from' }[mode];
    setStatus(touchUI ? `${verb} subject. Use Add or Remove to refine it.` : `${verb} subject. Shift-click to add more, ⌥-click to remove.`);
  } catch (err) {
    console.error(err);
    setStatus(`Selection failed: ${err.message}`, true);
  }
}

function undo() {
  if (!blurOn() || state.history.length === 0 || state.busyCount > 0 || state.stroke) return;
  const entry = state.history.pop();
  state.paint = entry.paint;
  if (entry.mask !== state.mask) {
    state.mask = entry.mask;
    refineMask();
  } else {
    rebuildMatte(); // only brush strokes changed; skip re-running the edge refinement
  }
  updateControls();
  setStatus('Undid last change.');
}

function setPickMode(mode) {
  state.pickMode = mode;
  for (const [button, value] of [[els.pickReplace, 'replace'], [els.pickAdd, 'add'], [els.pickSubtract, 'subtract']]) {
    button.classList.toggle('active', value === mode);
    button.setAttribute('aria-checked', String(value === mode));
  }
}

// ---------- Brush ----------

function setTool(tool) {
  if (!blurOn() && tool === 'brush') return;
  state.tool = tool;
  const brush = tool === 'brush';
  els.toolSelect.classList.toggle('active', !brush);
  els.toolBrush.classList.toggle('active', brush);
  els.toolSelect.setAttribute('aria-checked', String(!brush));
  els.toolBrush.setAttribute('aria-checked', String(brush));
  els.selectOptions.hidden = brush;
  els.brushOptions.hidden = !brush;
  els.stage.classList.toggle('brush', brush);
  document.querySelector('.app').classList.toggle('brush-tool', brush); // shows the brush bar
  drawOverlay();
}

function setBrushErase(erase) {
  state.brushErase = erase;
  els.brushAdd.classList.toggle('active', !erase);
  els.brushErase.classList.toggle('active', erase);
  els.brushAdd.setAttribute('aria-checked', String(!erase));
  els.brushErase.setAttribute('aria-checked', String(erase));
  els.barAdd.classList.toggle('active', !erase);
  els.barErase.classList.toggle('active', erase);
  els.barAdd.setAttribute('aria-checked', String(!erase));
  els.barErase.setAttribute('aria-checked', String(erase));
  drawOverlay();
}

function setBrushSize(size) {
  const clamped = Math.min(100, Math.max(1, Math.round(size)));
  els.brushSize.value = clamped;
  els.barSize.value = clamped;
  els.brushSizeValue.textContent = clamped;
  showBrushSizePreview();
  drawOverlay();
}

// While the brush size changes, the brush shows at its real size in the
// middle of the photo, and for a moment after the slider is let go.
const SIZE_PREVIEW_MS = 800;
let sizePreviewTimer = 0;
let brushSliderHeld = false;

function showBrushSizePreview() {
  state.sizePreview = true;
  clearTimeout(sizePreviewTimer);
  sizePreviewTimer = setTimeout(hideBrushSizePreview, SIZE_PREVIEW_MS);
}

function hideBrushSizePreview() {
  if (brushSliderHeld) return; // shown until the slider is let go
  state.sizePreview = false;
  drawOverlay();
}

function releaseBrushSlider() {
  if (!brushSliderHeld) return;
  brushSliderHeld = false;
  clearTimeout(sizePreviewTimer);
  sizePreviewTimer = setTimeout(hideBrushSizePreview, SIZE_PREVIEW_MS);
}

/** Brush radius in work-resolution pixels. */
function brushRadiusWork() {
  const { width, height } = state.work;
  return Math.max(1, (Number(els.brushSize.value) / 100) * BRUSH_MAX_RADIUS * Math.max(width, height));
}

function isErasing() {
  return state.brushErase !== state.altDown; // ⌥ flips the current mode
}

function startStroke(event) {
  if (state.tool !== 'brush' || !blurOn() || state.busyCount > 0 || event.button !== 0 || !subjectSectionShowing()) return;
  event.preventDefault();
  els.canvas.setPointerCapture(event.pointerId);
  pushHistory();

  // The overlay draws in view coordinates; the paint layer is in the photo's own.
  const view = eventToView(event);
  const [x, y] = viewToSource(view);
  const { width: w, height: h } = state.work;
  const erase = event.altKey !== state.brushErase;
  const wx = x * w;
  const wy = y * h;
  strokeSegment(state.paint, w, h, wx, wy, wx, wy, brushRadiusWork(), erase);
  state.stroke = { points: [view], erase, last: [wx, wy], touch: event.pointerType === 'touch' };
  state.cursor = view;
  drawOverlay();
}

function continueStroke(event) {
  if (!state.source) return;
  state.pointer = { clientX: event.clientX, clientY: event.clientY };
  state.cursor = eventToView(event);
  if (state.stroke) {
    const { width: w, height: h } = state.work;
    // Coalesced events keep fast strokes smooth.
    const events = event.getCoalescedEvents?.() ?? [event];
    for (const e of events.length ? events : [event]) {
      const view = eventToView(e);
      const [ex, ey] = viewToSource(view);
      const wx = ex * w;
      const wy = ey * h;
      const [lx, ly] = state.stroke.last;
      strokeSegment(state.paint, w, h, lx, ly, wx, wy, brushRadiusWork(), state.stroke.erase);
      state.stroke.last = [wx, wy];
      state.stroke.points.push(view);
    }
  }
  if (state.tool === 'brush') drawOverlay();
}

function endStroke() {
  if (!state.stroke) return;
  const { erase, touch } = state.stroke;
  state.stroke = null;
  if (touch && state.layout?.zoomed) showTwoFingerTip();
  rebuildMatte(); // the blur is recomputed once per stroke; the overlay shows it live
  drawOverlay();
  setStatus(erase ? 'Erased from subject.' : 'Painted onto subject.');
}

/** Live stroke preview and brush cursor, drawn on a canvas over the photo. */
function drawOverlay() {
  const overlay = els.overlay;
  const rect = els.canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (overlay.width !== w || overlay.height !== h) {
    overlay.width = w;
    overlay.height = h;
  }
  const ctx = overlay.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const L = state.layout;
  if (!state.source || !L) return;
  // Normalised view position → overlay pixels (only part of the view shows when zoomed in).
  const kx = w / L.visW;
  const ky = h / L.visH;
  const ox = (u) => (u * L.vw - L.x0) * kx;
  const oy = (v) => (v * L.vh - L.y0) * ky;
  if (state.cropping) {
    drawCropOverlay(ctx, w, h, dpr, ox, oy);
    return;
  }
  if (state.tool !== 'brush' || !subjectSectionShowing()) return;

  // Work pixels → photo pixels → overlay pixels (rotation and flips keep circles round).
  const radius = brushRadiusWork() * (state.source.width / state.work.width) * kx;

  if (state.stroke) {
    ctx.strokeStyle = ctx.fillStyle = state.stroke.erase ? STROKE_ERASE_COLOR : STROKE_ADD_COLOR;
    ctx.lineWidth = radius * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pts = state.stroke.points;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(ox(pts[0][0]), oy(pts[0][1]), radius, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(ox(pts[0][0]), oy(pts[0][1]));
      for (const [px, py] of pts) ctx.lineTo(ox(px), oy(py));
      ctx.stroke();
    }
  }

  const erase = state.stroke ? state.stroke.erase : isErasing();
  if (state.sizePreview && (brushSliderHeld || !state.cursor)) {
    // What one dab covers, in the middle of the part of the photo that shows.
    ctx.fillStyle = erase ? STROKE_ERASE_COLOR : STROKE_ADD_COLOR;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, radius, 0, Math.PI * 2);
    ctx.fill();
    drawBrushRing(ctx, w / 2, h / 2, radius, dpr, erase);
  } else if (state.cursor) {
    drawBrushRing(ctx, ox(state.cursor[0]), oy(state.cursor[1]), radius, dpr, erase);
  }
}

/** The brush outline, with "+" when adding and "−" when erasing. */
function drawBrushRing(ctx, cx, cy, radius, dpr, erase) {
  ctx.lineWidth = 3 * dpr;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1.25 * dpr;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  // "+" when adding, "−" when erasing.
  const s = 4 * dpr;
  ctx.beginPath();
  ctx.moveTo(cx - s, cy);
  ctx.lineTo(cx + s, cy);
  if (!erase) {
    ctx.moveTo(cx, cy - s);
    ctx.lineTo(cx, cy + s);
  }
  ctx.stroke();
}

// ---------- Rendering ----------

let renderQueued = false;

function render() {
  updatePresetBars();
  if (renderQueued) return;
  renderQueued = true;
  onNextFrame(() => {
    renderQueued = false;
    renderNow();
  });
}

/** Runs `fn` once, on the next frame. */
function onNextFrame(fn) {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    fn();
  };
  // Prefer the next frame, but frames stop while the window is hidden or covered
  // (even after being requested), so a timer makes sure it still happens.
  if (document.visibilityState === 'visible') {
    requestAnimationFrame(run);
    setTimeout(run, 100);
  } else {
    setTimeout(run, 0);
  }
}

/**
 * Where the view (the crop, or the whole frame while cropping) sits on screen.
 * Fitted, all of it fits the viewport; zoomed in, the canvas covers at most
 * the viewport and shows the part of the view around the zoom centre.
 * CSS sizes are in CSS px; vw/vh, x0/y0 and visW/visH are in view (photo) px.
 * Also keeps the zoom centre where the visible part stays inside the view.
 */
function updateLayout() {
  const [vw, vh] = viewSize();
  const style = getComputedStyle(els.viewport);
  const padLeft = parseFloat(style.paddingLeft);
  const padTop = parseFloat(style.paddingTop);
  const availW = Math.max(1, els.viewport.clientWidth - padLeft - parseFloat(style.paddingRight));
  const availH = Math.max(1, els.viewport.clientHeight - padTop - parseFloat(style.paddingBottom));
  const dpr = window.devicePixelRatio || 1;
  // Fit the viewport, but never show more than one CSS px per photo px.
  const fit = Math.max(0.01, Math.min(availW / vw, availH / vh, 1));
  const max = Math.max(fit, ZOOM_MAX / dpr);
  const z = state.zoom;
  const scale = z.scale == null ? fit : Math.min(max, Math.max(fit, z.scale));
  const cssW = Math.min(vw * scale, availW);
  const cssH = Math.min(vh * scale, availH);
  const visW = cssW / scale;
  const visH = cssH / scale;
  const cx = Math.min(vw - visW / 2, Math.max(visW / 2, z.cx * vw));
  const cy = Math.min(vh - visH / 2, Math.max(visH / 2, z.cy * vh));
  z.cx = cx / vw;
  z.cy = cy / vh;
  const box = els.viewport.getBoundingClientRect();
  state.layout = {
    vw,
    vh,
    dpr,
    fit,
    max,
    scale,
    zoomed: scale > fit * 1.001,
    cssW,
    cssH,
    visW,
    visH,
    x0: cx - visW / 2,
    y0: cy - visH / 2,
    // The canvas stays centred in the viewport, however large it is.
    centerX: box.left + padLeft + availW / 2,
    centerY: box.top + padTop + availH / 2,
  };
  return state.layout;
}

/**
 * The size the photo renders at (rw × rh). Fitted: matching device pixels
 * (an uncropped, unrotated photo is drawn 1:1), capped by the source and the
 * preview limits. Zoomed in: sharper, in doublings of that, so a pinch only
 * re-renders a few times, up to the photo's own resolution.
 */
function renderSize(L) {
  const [sw, sh] = sourceSize();
  const long = Math.max(sw, sh);
  const fitScale = Math.min(L.fit * L.dpr, PREVIEW_MAX / Math.max(L.vw, L.vh), PREVIEW_SOURCE_MAX / long, 1);
  let scale = fitScale;
  const want = L.scale * L.dpr;
  if (L.zoomed && want > fitScale) {
    const top = Math.max(fitScale, Math.min(1, ZOOM_SOURCE_MAX / long));
    scale = Math.min(top, fitScale * 2 ** Math.ceil(Math.log2(want / fitScale) - 1e-6));
  }
  return { scale, rw: Math.max(1, Math.round(sw * scale)), rh: Math.max(1, Math.round(sh * scale)) };
}

// Render caches per render size: the fitted one and the latest zoomed-in one,
// so zooming back out (or in again) doesn't redo the blur.
const previewCaches = new Map();

function previewCacheFor(rw, rh) {
  const key = `${rw}x${rh}`;
  const cache = previewCaches.get(key) ?? { base: {}, glow: {} };
  previewCaches.delete(key);
  previewCaches.set(key, cache); // most recently used last
  while (previewCaches.size > 2) previewCaches.delete(previewCaches.keys().next().value);
  return cache;
}

const matteOverlayCache = {};

/** Tinted subject silhouette for "Highlight subject", at work resolution. */
function matteOverlay() {
  const color = getComputedStyle(document.documentElement).getPropertyValue('--overlay').trim();
  const { width, height } = state.matteCanvas;
  return cached(matteOverlayCache, `${state.matteVersion}|${color}`, () =>
    renderMatteOverlay(state.matteCanvas, width, height, color),
  );
}

/** Renders the edited photo and its overlays at the size the view needs, then draws it. */
function renderNow() {
  if (!state.source) return;
  const { scale, rw, rh } = renderSize(updateLayout());
  const layers = [];
  if (!state.comparing) {
    // A private copy: the GPU canvas is shared, and zooming redraws this later.
    layers.push({ image: finalImage(rw, rh, previewCacheFor(rw, rh), { copy: true }) });
    if (els.showBlurMap.checked && depthActive()) layers.push({ image: blurMapOverlay(currentCoc()), alpha: 0.85 });
    if (els.showMask.checked && blurOn() && state.matteCanvas) layers.push({ image: matteOverlay() });
  }
  state.rendered = { rw, rh, scale, layers };
  drawView();
}

/** Draws the last render into the canvas at the current zoom and pan (cheap: no re-rendering). */
function drawView() {
  if (!state.source || !state.rendered) return;
  const L = updateLayout();
  const canvas = els.canvas;
  const w = Math.max(1, Math.round(L.cssW * L.dpr));
  const h = Math.max(1, Math.round(L.cssH * L.dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  canvas.style.width = `${L.cssW}px`;
  canvas.style.height = `${L.cssH}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = CROP_EMPTY;
  ctx.fillRect(0, 0, w, h);
  // Everything below is drawn in photo pixels; this places it cropped, rotated,
  // flipped and zoomed, with the visible part of the view filling the canvas.
  const kx = w / L.visW;
  const ky = h / L.visH;
  ctx.setTransform(...multiply([kx, 0, 0, ky, -L.x0 * kx, -L.y0 * ky], viewMatrix()));
  ctx.imageSmoothingQuality = 'high';
  const [sw, sh] = sourceSize();
  const layers = state.comparing ? [{ image: state.source }] : state.rendered.layers;
  const fullRes = state.comparing || state.rendered.scale >= 1;
  const crisp = fullRes && L.scale * L.dpr >= ZOOM_PIXELATED;
  layers.forEach(({ image, alpha = 1 }, i) => {
    // Only the photo goes crisp; the overlays are low resolution and stay smooth.
    ctx.imageSmoothingEnabled = !(crisp && i === 0);
    ctx.globalAlpha = alpha;
    ctx.drawImage(image, 0, 0, sw, sh);
  });
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = true;
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  // The pointer stayed put while the photo moved under it: keep the brush cursor there.
  if (state.cursor && state.pointer) state.cursor = eventToView(state.pointer);
  drawOverlay();
  updateZoomControls(L);
}

// ---------- Zoom ----------
// Pinch (or ⌘-scroll) zooms around the pointer, scrolling pans, ⌘+ ⌘− ⌘0 ⌘1
// from the View menu. Zooming redraws the last render straight away, then
// re-renders sharper once it pauses.

let viewQueued = false;
let settleTimer = null;

/** Redraws for a zoom or pan change on the next frame, and re-renders once zooming pauses. */
function requestView() {
  if (!viewQueued && !renderQueued) {
    viewQueued = true;
    onNextFrame(() => {
      viewQueued = false;
      drawView();
    });
  }
  clearTimeout(settleTimer);
  settleTimer = setTimeout(settleZoom, ZOOM_SETTLE_MS);
}

function settleZoom() {
  if (!state.source || !state.rendered) return;
  const { rw, rh } = renderSize(updateLayout());
  if (rw !== state.rendered.rw || rh !== state.rendered.rh) render();
}

/** Zooms to `scale` (CSS px per view px), keeping the view point under (clientX, clientY) in place. */
function zoomTo(scale, clientX, clientY) {
  if (!state.source || !state.layout) return;
  // Fresh, not as last drawn: a trackpad sends several pinch events per frame.
  const L = updateLayout();
  const next = Math.min(L.max, Math.max(L.fit, scale));
  const dx = (clientX ?? L.centerX) - L.centerX;
  const dy = (clientY ?? L.centerY) - L.centerY;
  // The view point under the pointer, kept to the photo when pointing at the margin.
  const ux = Math.min(L.vw, Math.max(0, L.x0 + L.visW / 2 + dx / L.scale));
  const uy = Math.min(L.vh, Math.max(0, L.y0 + L.visH / 2 + dy / L.scale));
  const fitted = next <= L.fit * 1.001;
  state.zoom = {
    scale: fitted ? null : next, // null: keep fitting as the window resizes
    cx: fitted ? 0.5 : (ux - dx / next) / L.vw,
    cy: fitted ? 0.5 : (uy - dy / next) / L.vh,
  };
  requestView();
}

function zoomBy(factor, clientX, clientY) {
  if (state.source && state.layout) zoomTo(updateLayout().scale * factor, clientX, clientY);
}

/** ⌘+ / ⌘−: the next zoom step in or out. */
function zoomStep(dir) {
  if (!state.source || !state.layout) return;
  const L = updateLayout();
  const level = L.scale * L.dpr;
  const fitLevel = L.fit * L.dpr;
  if (dir > 0) {
    const next = ZOOM_STEPS.find((s) => s > level * 1.001 && s > fitLevel * 1.001) ?? ZOOM_MAX;
    zoomTo(next / L.dpr);
  } else {
    const next = ZOOM_STEPS.findLast((s) => s < level / 1.001);
    zoomTo(next && next > fitLevel * 1.001 ? next / L.dpr : L.fit);
  }
}

function zoomFit() {
  if (!state.source) return;
  state.zoom = { scale: null, cx: 0.5, cy: 0.5 };
  requestView();
}

/** 100 %: one photo pixel per screen pixel. */
function zoomActual() {
  if (!state.source || !state.layout) return;
  const L = updateLayout();
  if (1 / L.dpr > L.fit * 1.001) zoomTo(1 / L.dpr);
  else zoomStep(1); // already shown at 100 % or larger when fitted
}

function onZoomCommand(action) {
  if (action === 'in') zoomStep(1);
  else if (action === 'out') zoomStep(-1);
  else if (action === 'fit') zoomFit();
  else if (action === 'actual') zoomActual();
}

/** Moves the zoomed-in view by (dx, dy) CSS px. */
function panBy(dx, dy) {
  if (!state.source || !state.layout) return;
  const L = updateLayout(); // also keeps the centre inside the photo between events
  if (!L.zoomed) return;
  state.zoom.cx += dx / L.scale / L.vw;
  state.zoom.cy += dy / L.scale / L.vh;
  requestView();
}

/** The photo point at the centre of a zoomed-in view, so geometry changes keep it in view. */
function zoomAnchor() {
  if (!state.source || state.zoom.scale == null) return null;
  return viewToSource([state.zoom.cx, state.zoom.cy]);
}

function restoreZoomAnchor(anchor) {
  if (!anchor) return;
  const [sw, sh] = sourceSize();
  const [vw, vh] = viewSize();
  const [x, y] = apply(viewMatrix(), anchor[0] * sw, anchor[1] * sh);
  state.zoom.cx = x / vw;
  state.zoom.cy = y / vh;
}

function updateZoomControls(L) {
  els.zoomBar.hidden = !state.source;
  const percent = Math.round(L.scale * L.dpr * 100);
  els.zoomLevel.textContent = `${percent}%`;
  els.zoomLevel.title = L.zoomed ? 'Zoom to fit (⌘0)' : 'Actual size (⌘1)';
  els.zoomOut.disabled = !L.zoomed;
  els.zoomIn.disabled = L.scale >= L.max * 0.999;
}

// ---------- Film / colour ----------

function filmSettings() {
  const look = findLook(state.lookId);
  const strength = Number(els.lookStrength.value) / 100;
  return {
    wb: els.autoWb.checked,
    exposure: els.autoExposure.checked,
    look,
    strength,
    halation: look ? (look.halation ?? 0) * strength * HALATION_GAIN : 0,
    grain: Number(els.grain.value) / 100,
    mono: !!look?.mono,
  };
}

const gpu = FilmGL.create();
const lens = LensBlurGL.create();

// LUTs per photo: auto-only and each full-strength look are built once; the
// strength slider just blends between them.
const lutCache = new Map();

function lutFor(key, build) {
  if (!lutCache.has(key)) lutCache.set(key, build());
  return lutCache.get(key);
}

function currentLut(f) {
  const analysis = selectCorrections(state.analysis, { whiteBalance: f.wb, exposure: f.exposure });
  const key = `${f.wb}|${f.exposure}`;
  const base = lutFor(`${key}|none`, () => buildLut({ analysis }));
  if (!f.look || f.strength <= 0) return base;
  const full = lutFor(`${key}|${f.look.id}`, () => buildLut({ analysis, look: f.look }));
  if (f.strength >= 1) return full;
  // One-slot cache: blends are cheap, but a stable object avoids re-uploading the GPU texture.
  return cached(blendCache, `${key}|${f.look.id}|${f.strength}|${state.loadToken}|${state.analysisVersion}`, () =>
    blendLuts(base, full, f.strength),
  );
}
const blendCache = {};

// Each stage is cached so moving one slider only redoes the work after it.
function cached(slot, key, compute) {
  if (slot.key !== key) {
    slot.key = key;
    slot.value = compute();
  }
  return slot.value;
}

/**
 * Blur → colour grade → halation → grain, at (w, h).
 * Pass a cache for interactive previews; `copy` returns a canvas that stays valid.
 */
function finalImage(w, h, cache = { base: {}, glow: {} }, { copy = false } = {}) {
  const bgStrength = backgroundBlurOn() ? Number(els.strength.value) : 0;
  const fgStrength = foregroundBlurOn() ? Number(els.foreground.value) : 0;
  const useDepth = depthActive();
  // Without depth (no GPU, or estimation failed) only the background can be blurred.
  const blurStrength = useDepth ? Math.max(bgStrength, fgStrength) : bgStrength;
  const blur = blurStrength > 0 && !!state.matteCanvas;
  const highlights = Number(els.bokehHighlights.value) / 100;
  const coc = useDepth && blur ? currentCoc() : null;
  const blurKey = blur
    ? `${state.matteVersion}|${bgStrength}|${fgStrength}|${state.bokehShape}|${highlights}|${useDepth ? `${state.depthVersion}|${state.focusVersion}|${els.falloff.value}` : 'flat'}`
    : 'sharp';
  const baseKey = `${state.loadToken}|${w}x${h}|${blurKey}`;
  const base = cached(cache.base, baseKey, () => {
    // At full size the photo is used directly; previews work from a scaled copy.
    const full = w === state.source.width && h === state.source.height;
    const sharp = full ? state.source : cached(cache.sharp ?? (cache.sharp = {}), `${state.loadToken}|${w}x${h}`, () => drawScaled(state.source, w, h));
    if (!blur) return full ? drawScaled(state.source, w, h) : sharp;
    const opts = { strength: blurStrength, shape: state.bokehShape, highlights };
    if (useDepth) return renderDepthLensBlur(lens, sharp, coc, w, h, opts);
    return renderLensBlur(lens, sharp, state.matteCanvas, w, h, opts);
  });

  const f = filmSettings();
  const manual = manualOptions();
  if (!f.wb && !f.exposure && !f.look && f.grain <= 0 && !manual) return base;

  const glow = f.halation > 0 ? cached(cache.glow, baseKey, () => makeGlow(base)) : null;
  const lut = currentLut(f);
  return renderFilm(gpu, base, {
    lut,
    glow,
    halation: f.halation,
    grainAmount: f.grain,
    grain: makeGrain(w, h, GRAIN_SEED),
    mono: f.mono,
    manual: manual && hasLocalTone(state.manual) ? { ...manual, local: localBase(cache, base, lut) } : manual,
    copy,
  });
}

/**
 * Base layer for local highlights/shadows, from the photo as graded up to that
 * point (blur, auto, look, manual exposure/white balance) at reduced size.
 * Rebuilt only when one of those changes, so dragging Highlights or Shadows
 * just updates two shader uniforms.
 */
function localBase(cache, base, lut) {
  const before = manualBeforeLocal(state.manual);
  const key = JSON.stringify(before);
  const slot = (cache.local ??= {});
  if (slot.base !== base || slot.lut !== lut || slot.key !== key) {
    const scale = Math.min(1, LOCAL_TONE_MAX / Math.max(base.width, base.height));
    const lw = Math.max(1, Math.round(base.width * scale));
    const lh = Math.max(1, Math.round(base.height * scale));
    const small = drawScaled(base, lw, lh).getContext('2d').getImageData(0, 0, lw, lh);
    gradePixels(small.data, lut, before);
    Object.assign(slot, { base, lut, key, value: localToneBase(small.data, lw, lh) });
  }
  return slot.value;
}

// ---------- Manual colour ----------

const MANUAL_SLIDERS = [
  { group: 'Light' },
  { key: 'exposure', label: 'Exposure', min: -2, max: 2, step: 0.05, format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} EV` },
  { group: 'White balance' },
  { key: 'temperature', label: 'Temperature', min: -100, max: 100 },
  { key: 'tint', label: 'Tint', min: -100, max: 100 },
  { group: 'Tone' },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100 },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100 },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100 },
  { group: 'Presence' },
  { key: 'clarity', label: 'Clarity', min: -100, max: 100 },
  { key: 'vibrance', label: 'Vibrance', min: -100, max: 100 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
];
const signed = (v) => `${v > 0 ? '+' : ''}${v}`;
const manualControls = new Map(); // key -> { input, output, format }

function buildManualSliders() {
  for (const spec of MANUAL_SLIDERS) {
    if (spec.group) {
      const h = document.createElement('div');
      h.className = 'manual-group';
      h.textContent = spec.group;
      els.manualSliders.appendChild(h);
      continue;
    }
    const label = document.createElement('label');
    label.className = 'slider';
    const text = document.createElement('span');
    text.className = 'slider-label';
    text.dataset.reset = spec.key;
    text.title = touchUI ? 'Double-tap to reset' : 'Double-click to reset';
    text.textContent = spec.label + ' ';
    const output = document.createElement('output');
    text.appendChild(output);
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min: spec.min, max: spec.max, step: spec.step ?? 1, value: 0, disabled: true });
    label.append(text, input);
    els.manualSliders.appendChild(label);

    const format = spec.format ?? signed;
    manualControls.set(spec.key, { input, output, format });
    input.addEventListener('input', () => setManual(spec.key, Number(input.value)));
    onDoubleActivate(text, () => setManual(spec.key, 0));
  }
  syncManualControls();
}

function syncManualControls() {
  for (const [key, { input, output, format }] of manualControls) {
    const v = state.manual[key];
    input.value = v;
    output.textContent = format(v);
    output.classList.toggle('changed', v !== 0);
  }
  els.manualReset.disabled = !state.source || isManualIdentity(state.manual);
  updatePresetBars();
}

// ---------- Presets (Blur and Manual Color) ----------
// Saved in the app's settings file (through the main process), so they survive
// restarts and can be applied to any photo. Each panel has the same preset bar:
// a menu (shows the matching preset, or Custom), Save… and Delete.

const MANUAL_RANGES = Object.fromEntries(MANUAL_SLIDERS.filter((s) => s.key).map((s) => [s.key, { min: s.min, max: s.max }]));

/**
 * @param {string} kind 'blur' | 'manual' (storage key in the main process)
 * @param {{defaults: object, ranges: object, getValues: () => object,
 *          applyValues: (values: object) => void, canSave: () => boolean}} spec
 */
function createPresetBar(kind, spec) {
  const root = document.querySelector(`[data-presets="${kind}"]`);
  const select = root.querySelector('.preset-select');
  const saveButton = root.querySelector('.preset-save');
  const deleteButton = root.querySelector('.preset-delete');
  const nameRow = root.querySelector('.preset-name-row');
  const nameInput = root.querySelector('.preset-name');
  let presets = [];

  function update() {
    const hasImage = !!state.source;
    const current = matchingPreset(presets, spec.getValues(), spec.defaults);
    const options = [['', presets.length ? 'Custom' : 'No presets yet'], ...presets.map((p) => [p.name, p.name])];
    const signature = (list) => list.map(([v, t]) => `${v}\u0000${t}`).join('\u0001');
    if (signature([...select.options].map((o) => [o.value, o.textContent])) !== signature(options)) {
      select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    }
    select.value = current?.name ?? '';
    select.disabled = !hasImage || presets.length === 0;
    saveButton.disabled = !hasImage || !spec.canSave();
    deleteButton.disabled = !hasImage || !current;
  }

  function showNameRow(show) {
    nameRow.hidden = !show;
    if (!show) return;
    nameInput.value = select.value || '';
    nameInput.focus();
    nameInput.select();
  }

  async function save() {
    const name = cleanName(nameInput.value);
    if (!name) {
      nameInput.focus();
      return;
    }
    try {
      const list = await api.savePreset(kind, name, spec.getValues());
      if (!list) return; // replacing was cancelled
      presets = list;
      showNameRow(false);
      update();
      showToast(`Saved preset “${name}”.`);
    } catch (err) {
      showToast(`Couldn’t save the preset: ${err.message}`, { error: true });
    }
  }

  select.addEventListener('change', () => {
    const preset = findPreset(presets, select.value);
    if (preset) spec.applyValues(sanitizeValues(preset.values, spec.defaults, spec.ranges));
  });
  saveButton.addEventListener('click', () => showNameRow(nameRow.hidden));
  deleteButton.addEventListener('click', async () => {
    const name = select.value;
    if (!name) return;
    const list = await api.deletePreset(kind, name);
    if (!list) return;
    presets = list;
    update();
    showToast(`Deleted preset “${name}”.`);
  });
  nameRow.addEventListener('submit', (e) => {
    e.preventDefault();
    save();
  });
  root.querySelector('.preset-name-cancel').addEventListener('click', () => showNameRow(false));
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') showNameRow(false);
  });
  api.listPresets(kind).then((list) => {
    presets = list;
    update();
  });
  return { update };
}

// Blur settings as numbers (checkboxes and the bokeh shape as 0/1), so they
// store and compare like slider values.
const BLUR_DEFAULTS = Object.freeze({
  background: 0,
  backgroundStrength: 40,
  foreground: 0,
  foregroundStrength: 30,
  softness: 25,
  falloff: 100,
  hexagon: 0,
  bokehHighlights: 0,
});
const BLUR_RANGES = {
  background: { min: 0, max: 1 },
  foreground: { min: 0, max: 1 },
  hexagon: { min: 0, max: 1 },
  backgroundStrength: { min: 0, max: 100 },
  foregroundStrength: { min: 0, max: 100 },
  softness: { min: 0, max: 100 },
  falloff: { min: 0, max: 100 },
  bokehHighlights: { min: 0, max: 100 },
};

function blurValues() {
  return {
    background: els.blurEnabled.checked ? 1 : 0,
    backgroundStrength: Number(els.strength.value),
    foreground: els.blurForeground.checked ? 1 : 0,
    foregroundStrength: Number(els.foreground.value),
    softness: Number(els.softness.value),
    falloff: Number(els.falloff.value),
    hexagon: state.bokehShape === 'hexagon' ? 1 : 0,
    bokehHighlights: Number(els.bokehHighlights.value),
  };
}

function applyBlurValues(v) {
  const softnessChanged = Number(els.softness.value) !== v.softness;
  els.blurEnabled.checked = v.background === 1;
  els.blurForeground.checked = v.foreground === 1 && !!lens;
  for (const [input, output, value] of [
    [els.strength, els.strengthValue, v.backgroundStrength],
    [els.foreground, els.foregroundValue, v.foregroundStrength],
    [els.softness, els.softnessValue, v.softness],
    [els.falloff, els.falloffValue, v.falloff],
    [els.bokehHighlights, els.bokehHighlightsValue, v.bokehHighlights],
  ]) {
    input.value = value;
    output.textContent = String(value);
  }
  setBokehShape(v.hexagon === 1 ? 'hexagon' : 'circle');
  if (softnessChanged) rebuildMatte(); // edge softness shapes the subject matte
  onBlurToggled(); // detection, depth, status and controls follow the checkboxes
}

const presetBars = [];
function updatePresetBars() {
  for (const bar of presetBars) bar.update();
}

presetBars.push(
  createPresetBar('blur', {
    defaults: BLUR_DEFAULTS,
    ranges: BLUR_RANGES,
    getValues: blurValues,
    applyValues: applyBlurValues,
    canSave: () => els.blurEnabled.checked || els.blurForeground.checked,
  }),
  createPresetBar('manual', {
    defaults: MANUAL_DEFAULTS,
    ranges: MANUAL_RANGES,
    getValues: () => ({ ...state.manual }),
    applyValues: (values) => {
      state.manual = values;
      syncManualControls();
      render();
    },
    canSave: () => !isManualIdentity(state.manual),
  }),
);

function setManual(key, value) {
  state.manual = { ...state.manual, [key]: value };
  syncManualControls();
  render();
}

function resetManual({ silent = false } = {}) {
  state.manual = { ...MANUAL_DEFAULTS };
  syncManualControls();
  if (!silent) render();
}

const manualCache = {};

/** Manual settings prepared for the renderers (null when nothing is adjusted). */
function manualOptions() {
  const m = state.manual;
  if (isManualIdentity(m)) return null;
  return cached(manualCache, JSON.stringify(m), () => ({
    settings: m,
    pre: manualPre(m),
    curve: manualToneCurve(m), // stable object, so the GPU texture uploads only on change
    saturation: m.saturation,
    vibrance: m.vibrance,
  }));
}

function updateAutoSummary() {
  const wb = els.autoWb.checked;
  const exposure = els.autoExposure.checked;
  let text = '';
  if (state.analysis && (wb || exposure)) {
    const changes = describeAnalysis(selectCorrections(state.analysis, { whiteBalance: wb, exposure }));
    if (changes) text = `Auto: ${changes}.`;
    else text = wb ? 'Auto: no changes needed.' : 'Exposure looks good.';
  }
  if (!wb && state.lookId) text = `${text} White balance kept as shot, like film.`.trim();
  els.autoSummary.textContent = text;
}

function buildLookButtons() {
  const options = [{ id: null, name: 'None', description: 'No film look applied.' }, ...LOOKS];
  for (const look of options) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'look';
    b.textContent = look.name;
    b.title = look.description;
    b.dataset.lookId = look.id ?? '';
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => setLook(look.id));
    els.looks.appendChild(b);
  }
  setLook(null, { resetGrain: false });
}

function setLook(id, { resetGrain = true } = {}) {
  // Going from no look to a film look turns auto white balance off (film keeps
  // the colour of the light); going back to None turns it on again. Switching
  // between looks leaves the user's choice alone.
  if (!!id !== !!state.lookId) els.autoWb.checked = !id;
  state.lookId = id;
  const look = findLook(id);
  for (const b of els.looks.children) {
    const active = (b.dataset.lookId || null) === id;
    b.classList.toggle('active', active);
    b.setAttribute('aria-checked', String(active));
  }
  els.lookDescription.textContent = look ? look.description : 'No film look applied.';
  updateAutoSummary();
  if (resetGrain) setSlider(els.grain, els.grainValue, look ? look.grain : 0);
  updateControls();
  render();
}

function setSlider(input, output, value) {
  input.value = value;
  output.textContent = String(value);
}

// ---------- Crop & Rotate ----------
// Geometry is applied last (see geometry.js): masks, brush strokes and depth
// stay in the photo's own orientation, so cropping or rotating never redoes them.

function freshGeometry() {
  return { ...IDENTITY, crop: { ...IDENTITY.crop } };
}

function sourceSize() {
  return [state.source.width, state.source.height];
}

/** Photo pixels → view pixels: the crop, or the whole straightened frame while cropping. */
function viewMatrix() {
  const [sw, sh] = sourceSize();
  return geometryMatrix(state.geom, sw, sh, { crop: !state.cropping });
}

/** Size of what the viewport shows, in photo pixels. */
function viewSize() {
  const [sw, sh] = sourceSize();
  const [fw, fh] = frameSize(state.geom, sw, sh);
  return state.cropping ? [fw, fh] : [state.geom.crop.w * fw, state.geom.crop.h * fh];
}

/** Locked crop aspect ratio (pixel width / height), or null for Free. */
function lockedAspect() {
  const value = els.cropAspect.value;
  if (value === 'free' || !state.source) return null;
  const [sw, sh] = sourceSize();
  const ratio = value === 'original' ? Math.max(sw, sh) / Math.min(sw, sh) : Number(value);
  return state.cropPortrait ? 1 / ratio : ratio;
}

function cropCenter() {
  const c = state.geom.crop;
  return [c.x + c.w / 2, c.y + c.h / 2];
}

function setGeometry(geom) {
  const anchor = zoomAnchor();
  state.geom = geom;
  restoreZoomAnchor(anchor);
  if (!state.cropping) measureCrop();
  updateGeometryControls();
  render();
}

/**
 * Auto exposure measures only what's inside the crop, so cropping away a
 * bright sky or a dark doorway changes it the way it would for a photo framed
 * like that. Auto white balance keeps measuring the whole photo: the light is
 * the same everywhere, and a tight crop may have no neutral surface left to
 * judge it by. Re-measured when a crop is applied (not while dragging);
 * rotating and flipping keep the same pixels, so they don't re-measure.
 */
function measureCrop() {
  if (!state.work) return;
  const { width: ww, height: wh } = state.work;
  // At work resolution, in the photo's own orientation, snapped to whole pixels.
  const region = snapCrop(sourceRegion(state.geom), ww, wh);
  const key = JSON.stringify([region.angle, region.crop]);
  if (key === state.analysisKey) return;
  state.analysisKey = key;
  if (isIdentity(region)) {
    state.analysis = state.wholeAnalysis;
  } else {
    const [w, h] = outputSize(region, ww, wh);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(...geometryMatrix(region, ww, wh));
    ctx.drawImage(state.work, 0, 0);
    const pixels = ctx.getImageData(0, 0, w, h).data;
    state.analysis = analyzeImage(pixels, w, h, { whiteBalanceFrom: state.wholeAnalysis });
  }
  state.analysisVersion++;
  lutCache.clear();
  updateAutoSummary();
}

function updateGeometryControls() {
  const hasImage = !!state.source;
  for (const el of [els.cropEdit, els.cropAspect, els.angle, els.rotateLeft, els.rotateRight, els.flipH, els.flipV]) {
    el.disabled = !hasImage;
  }
  els.cropOrientation.disabled = !hasImage || els.cropAspect.value === '1';
  els.geometryReset.disabled = !hasImage || (isIdentity(state.geom) && els.cropAspect.value === 'free');
  els.angle.value = state.geom.angle;
  els.angleValue.textContent = `${state.geom.angle.toFixed(1)}°`;
  els.cropEdit.textContent = state.cropping ? 'Done' : 'Crop';
  els.cropEdit.classList.toggle('btn-primary', state.cropping);
  els.cropEdit.title = state.cropping ? 'Finish cropping (Return)' : 'Crop (C)';
  els.cropCancel.hidden = !state.cropping;
}

function resetGeometry({ silent = false } = {}) {
  const anchor = silent ? null : zoomAnchor();
  state.geom = freshGeometry();
  state.cropAuto = true;
  state.angleBase = null;
  state.cropDrag = null;
  state.cropping = false;
  state.cropSnapshot = null;
  els.stage.classList.remove('cropping');
  els.canvas.style.cursor = '';
  els.cropAspect.value = 'free';
  if (state.source) state.cropPortrait = state.source.height > state.source.width;
  if (silent) return;
  restoreZoomAnchor(anchor);
  measureCrop();
  updateGeometryControls();
  drawOverlay();
  render();
}

/** Shows the crop tool (the whole frame with the crop on top), or applies it. */
function setCropping(on, { cancel = false } = {}) {
  if (!state.source || state.cropping === on) return;
  const anchor = zoomAnchor(); // what's in the middle stays there between the crop and the whole frame
  if (on) {
    state.cropSnapshot = {
      geom: state.geom,
      cropAuto: state.cropAuto,
      cropPortrait: state.cropPortrait,
      aspect: els.cropAspect.value,
    };
  } else if (cancel && state.cropSnapshot) {
    const snap = state.cropSnapshot;
    state.geom = snap.geom;
    state.cropAuto = snap.cropAuto;
    state.cropPortrait = snap.cropPortrait;
    els.cropAspect.value = snap.aspect;
  }
  state.cropping = on;
  state.cropStartedAt = on ? performance.now() : 0;
  state.cropDrag = null;
  state.angleBase = null;
  restoreZoomAnchor(anchor);
  if (!on) {
    state.cropSnapshot = null;
    measureCrop(); // the crop is applied (or back to what it was)
  }
  els.stage.classList.toggle('cropping', on);
  els.canvas.style.cursor = '';
  state.cursor = null;
  updateGeometryControls();
  render();
}

function rotateBy(dir) {
  if (!state.source) return;
  state.angleBase = null;
  state.cropPortrait = !state.cropPortrait; // a locked ratio turns with the photo
  setGeometry(rotateQuarter(state.geom, dir));
}

function flipAxis(axis) {
  if (!state.source) return;
  state.angleBase = null;
  setGeometry(flip(state.geom, axis));
}

/** Re-fits the crop to the locked aspect ratio, staying where it was. */
function applyAspect() {
  const aspect = lockedAspect();
  if (!aspect) return;
  const [sw, sh] = sourceSize();
  state.cropAuto = false;
  state.angleBase = null;
  setGeometry({ ...state.geom, crop: cropAround(cropCenter(), aspect, state.geom, sw, sh) });
}

function onAspectChanged() {
  if (!state.source) return;
  setCropping(true);
  if (els.cropAspect.value !== 'free') {
    // Keep the current crop's orientation (a portrait crop stays portrait).
    const [sw, sh] = sourceSize();
    const current = cropAspect(state.geom.crop, state.geom, sw, sh);
    if (Math.abs(current - 1) > 1e-3) state.cropPortrait = current < 1;
  }
  applyAspect();
  updateGeometryControls();
}

function swapCropOrientation() {
  if (!state.source) return;
  setCropping(true);
  state.cropPortrait = !state.cropPortrait;
  if (lockedAspect()) {
    applyAspect();
  } else {
    // Free: the same crop shape, turned.
    const [sw, sh] = sourceSize();
    const aspect = 1 / cropAspect(state.geom.crop, state.geom, sw, sh);
    state.cropAuto = false;
    setGeometry({ ...state.geom, crop: cropAround(cropCenter(), aspect, state.geom, sw, sh) });
  }
}

function onAngleInput() {
  if (!state.source) return;
  const angle = Number(els.angle.value); // read first: entering the crop tool resyncs the slider
  setCropping(true); // show the whole frame and the grid while straightening
  // The crop at the start of the drag: dragging back brings it back. An
  // automatic crop stays the largest that fits.
  state.angleBase ??= state.cropAuto ? { ...IDENTITY.crop } : { ...state.geom.crop };
  const [sw, sh] = sourceSize();
  setGeometry(setAngle(state.geom, angle, sw, sh, state.angleBase));
}

function resetAngle() {
  if (!state.source || state.geom.angle === 0) return;
  const [sw, sh] = sourceSize();
  const base = state.cropAuto ? { ...IDENTITY.crop } : state.geom.crop;
  state.angleBase = null;
  setGeometry(setAngle(state.geom, 0, sw, sh, base));
}

/** Which part of the crop rectangle is under the pointer: an edge, a corner, inside ('move'), or null. */
function cropHandleAt(event) {
  const rect = els.canvas.getBoundingClientRect();
  const L = state.layout;
  const c = state.geom.crop;
  // Normalised frame position → client px (the frame is the view while cropping).
  const toX = (u) => rect.left + ((u * L.vw - L.x0) * rect.width) / L.visW;
  const toY = (v) => rect.top + ((v * L.vh - L.y0) * rect.height) / L.visH;
  const left = toX(c.x);
  const right = toX(c.x + c.w);
  const top = toY(c.y);
  const bottom = toY(c.y + c.h);
  const { clientX: x, clientY: y } = event;
  const r = event.pointerType === 'touch' ? CROP_HANDLE_HIT_TOUCH : CROP_HANDLE_HIT;
  const withinX = x >= left - r && x <= right + r;
  const withinY = y >= top - r && y <= bottom + r;
  // The nearer edge wins when a small crop puts both within reach.
  let v = '';
  if (withinX && Math.min(Math.abs(y - top), Math.abs(y - bottom)) <= r) v = Math.abs(y - top) <= Math.abs(y - bottom) ? 'n' : 's';
  let h = '';
  if (withinY && Math.min(Math.abs(x - left), Math.abs(x - right)) <= r) h = Math.abs(x - left) <= Math.abs(x - right) ? 'w' : 'e';
  if (v || h) return v + h;
  if (x > left && x < right && y > top && y < bottom) return 'move';
  return null;
}

const CROP_CURSORS = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize', move: 'move' };

function cropPointerDown(event) {
  if (event.button !== 0) return;
  const handle = cropHandleAt(event);
  if (!handle) return;
  // Maybe the second tap of a double-tap: it finishes the crop if it's lifted without dragging.
  const secondTap = handle === 'move' && event.pointerType === 'touch' && isSecondTap(event);
  event.preventDefault();
  els.canvas.setPointerCapture(event.pointerId);
  const rect = els.canvas.getBoundingClientRect();
  const L = state.layout;
  // The whole frame's on-screen size, so drags move the crop with the pointer at any zoom.
  const width = (rect.width * L.vw) / L.visW;
  const height = (rect.height * L.vh) / L.visH;
  state.cropDrag = { handle, start: { ...state.geom.crop }, x0: event.clientX, y0: event.clientY, width, height, secondTap };
}

function cropPointerMove(event) {
  const drag = state.cropDrag;
  if (!drag) {
    els.canvas.style.cursor = CROP_CURSORS[cropHandleAt(event)] ?? 'default';
    return;
  }
  const [sw, sh] = sourceSize();
  const dx = (event.clientX - drag.x0) / drag.width;
  const dy = (event.clientY - drag.y0) / drag.height;
  state.geom = { ...state.geom, crop: dragCrop(drag.start, drag.handle, dx, dy, lockedAspect(), state.geom, sw, sh) };
  state.cropAuto = false;
  state.angleBase = null;
  drawOverlay(); // the photo underneath doesn't change while cropping, only the rectangle
}

function cropPointerUp(event) {
  const drag = state.cropDrag;
  if (!drag) return;
  state.cropDrag = null;
  const moved = event ? Math.hypot(event.clientX - drag.x0, event.clientY - drag.y0) : Infinity;
  const tap = drag.handle === 'move' && moved <= TAP_SLOP;
  if (tap && drag.secondTap) {
    // A double-tap inside the crop finishes it, like Done.
    lastCropTap = null;
    setCropping(false);
    skipCanvasClick = true; // the tap's click mustn't start cropping again
    return;
  }
  // A tap inside the crop (no drag) may be the first of a double-tap.
  lastCropTap = tap ? { time: event.timeStamp, x: event.clientX, y: event.clientY } : null;
  updateGeometryControls();
}

// The last tap inside the crop rectangle, to recognise a double-tap.
let lastCropTap = null;
let skipCanvasClick = false;
const DOUBLE_TAP_MS = 350;

/** Whether this touch follows a tap inside the crop closely enough, in time and place, to make a double-tap. */
function isSecondTap(event) {
  const first = lastCropTap;
  lastCropTap = null;
  return !!first && event.timeStamp - first.time < DOUBLE_TAP_MS && Math.hypot(event.clientX - first.x, event.clientY - first.y) < 40;
}

/** On a phone with the Crop section showing, the photo is for cropping: a tap starts it, like the Crop button. */
function cropSectionShowing() {
  return phoneLayout.matches && document.querySelector('.tab[data-tab="crop"]')?.getAttribute('aria-selected') === 'true';
}

/** The crop tool: darkened outside, rule-of-thirds grid, and drag handles. */
function drawCropOverlay(ctx, w, h, dpr, ox, oy) {
  const c = state.geom.crop;
  const x = ox(c.x);
  const y = oy(c.y);
  const cw = ox(c.x + c.w) - x;
  const ch = oy(c.y + c.h) - y;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.rect(x, y, cw, ch);
  ctx.fill('evenodd');

  ctx.lineWidth = dpr;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.beginPath();
  for (const t of [1 / 3, 2 / 3]) {
    ctx.moveTo(x + cw * t, y);
    ctx.lineTo(x + cw * t, y + ch);
    ctx.moveTo(x, y + ch * t);
    ctx.lineTo(x + cw, y + ch * t);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.strokeRect(x + dpr / 2, y + dpr / 2, cw - dpr, ch - dpr);

  // Corner brackets and edge bars, inside the rectangle so they never clip.
  const t = 3 * dpr;
  const len = Math.min(18 * dpr, cw / 3, ch / 3);
  ctx.fillStyle = '#fff';
  for (const [px, py, sx, sy] of [[x, y, 1, 1], [x + cw, y, -1, 1], [x, y + ch, 1, -1], [x + cw, y + ch, -1, -1]]) {
    ctx.fillRect(sx > 0 ? px : px - len, sy > 0 ? py : py - t, len, t);
    ctx.fillRect(sx > 0 ? px : px - t, sy > 0 ? py : py - len, t, len);
  }
  const bar = Math.min(18 * dpr, cw / 4, ch / 4);
  ctx.fillRect(x + cw / 2 - bar / 2, y, bar, t);
  ctx.fillRect(x + cw / 2 - bar / 2, y + ch - t, bar, t);
  ctx.fillRect(x, y + ch / 2 - bar / 2, t, bar);
  ctx.fillRect(x + cw - t, y + ch / 2 - bar / 2, t, bar);
}

// ---------- Export ----------

/** The finished photo at full resolution: every edit, then crop, rotation and flips. */
function editedImage() {
  const [sw, sh] = sourceSize();
  const image = finalImage(sw, sh, undefined, { copy: true });
  if (isIdentity(state.geom)) return image;
  const geom = snapCrop(state.geom, sw, sh);
  const [ow, oh] = outputSize(geom, sw, sh);
  const out = new OffscreenCanvas(ow, oh);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(...geometryMatrix(geom, sw, sh));
  ctx.drawImage(image, 0, 0, sw, sh);
  releaseCanvas(image);
  return out;
}

/** Frees a full-size canvas's memory now rather than whenever it's collected (phones run out first). */
function releaseCanvas(canvas) {
  if (canvas instanceof OffscreenCanvas) canvas.width = canvas.height = 1;
}

/** Largest texture side the GPU renderers accept. */
function maxTextureSide() {
  return Math.min(gpu?.maxSize ?? Infinity, lens?.maxSize ?? Infinity);
}

/** Note for the export message when the photo had to be reduced on opening. */
function reducedNote() {
  if (!state.reducedFrom) return '';
  const [w, h] = sourceSize();
  const [ow, oh] = state.reducedFrom;
  return ` It was reduced to ${w} × ${h} from ${ow} × ${oh}, the largest this browser can edit.`;
}

function suggestedExportName() {
  const base = state.fileName.replace(/\.[^.]+$/, '') || 'image';
  return `${base}-blurred.jpg`;
}

async function exportImage() {
  if (!state.source || state.busyCount > 0) return;
  if (caps.exportMode !== 'dialog') return exportImageWeb();
  const filePath = await api.chooseSavePath(suggestedExportName());
  if (!filePath) return;

  const ext = filePath.split('.').pop().toLowerCase();
  const type = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  try {
    await withBusy('Exporting…', async () => {
      const result = editedImage();
      const blob = await result.convertToBlob({ type, quality: 0.95 });
      await api.writeImage(filePath, new Uint8Array(await blob.arrayBuffer()));
    });
    showToast(`Exported ${filePath.split(/[\\/]/).pop()}`);
  } catch (err) {
    console.error(err);
    showToast(`Export failed: ${err.message}`, { error: true });
  }
}

/**
 * Web export: encode first, then share (iPhone: the share sheet's Save Image
 * puts it in Photos) or download. If encoding took so long that the tap no
 * longer counts for sharing, a Share button in the message finishes it.
 */
async function exportImageWeb() {
  let file;
  try {
    file = await withBusy('Preparing…', async () => {
      const image = editedImage();
      const blob = await image.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
      releaseCanvas(image);
      return new File([blob], suggestedExportName(), { type: 'image/jpeg' });
    });
    deliver(await api.deliverImage(file), file);
  } catch (err) {
    console.error(err);
    showToast(`Export failed: ${err.message}`, { error: true });
  }
}

function deliver(result, file) {
  if (result.ok) {
    const note = reducedNote();
    if (result.method === 'download') showToast(`Downloaded ${file.name}.${note}`, { duration: note ? 8000 : 3500 });
    else if (note) showToast(`Shared.${note}`, { duration: 8000 });
  } else if (result.needsTap) {
    showToast('Your photo is ready.', {
      duration: 30000,
      action: {
        label: 'Share',
        run: async () => {
          try {
            deliver(await result.retry(), file);
          } catch (err) {
            console.error(err);
            showToast(`Couldn’t share: ${err.message}`, { error: true });
          }
        },
      },
    });
  }
  // Cancelled in the share sheet: nothing to say.
}

// ---------- Save to Photos ----------

const PHOTOS_MESSAGES = {
  denied:
    'Photo Editor isn’t allowed to add to Photos. Allow it in System Settings → Privacy & Security → Photos.',
  restricted: 'Adding to Photos is restricted on this Mac (for example by Screen Time or a device profile).',
};

async function saveToPhotos() {
  if (!state.source || state.busyCount > 0) return;
  try {
    const result = await withBusy('Saving to Photos…', async () => {
      const image = editedImage();
      const blob = await image.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
      return api.saveToPhotos(new Uint8Array(await blob.arrayBuffer()));
    });
    if (result.ok) {
      const when = result.date ? ', next to the original' : '';
      showToast(`Saved to Photos${when}.`);
    } else {
      showToast(PHOTOS_MESSAGES[result.error] ?? `Couldn’t save to Photos: ${result.message}`, { error: true, duration: 8000 });
    }
  } catch (err) {
    console.error(err);
    showToast(`Couldn’t save to Photos: ${err.message}`, { error: true, duration: 8000 });
  }
}

let toastTimer = null;
let toastAction = null;
function showToast(text, { error = false, duration = 3500, action = null } = {}) {
  els.toastText.textContent = text;
  toastAction = action?.run ?? null;
  els.toastAction.hidden = !action;
  if (action) els.toastAction.textContent = action.label;
  els.toast.classList.toggle('error', error);
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), duration);
}

els.toastAction.addEventListener('click', () => {
  const run = toastAction;
  els.toast.hidden = true;
  toastAction = null;
  run?.(); // straight from this tap, so the share sheet is allowed to open
});

/** Double-click, or double-tap on a touch screen (where dblclick isn't reliable). */
function onDoubleActivate(el, fn) {
  el.addEventListener('dblclick', (e) => {
    e.preventDefault();
    fn();
  });
  let lastTap = 0;
  el.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch') return;
    if (e.timeStamp - lastTap < 350) {
      lastTap = 0;
      e.preventDefault();
      fn();
    } else {
      lastTap = e.timeStamp;
    }
  });
}

// ---------- Events ----------

els.open.addEventListener('click', openViaDialog);
els.openEmpty.addEventListener('click', openViaDialog);
api.onMenuOpen(openViaDialog);
// ⌘S saves back to a photo handed over by another app; otherwise it exports a copy.
api.onMenuSave(() => (state.handedOver?.canSaveBack ? saveBack() : exportImage()));
api.onMenuExport(exportImage);
api.onMenuSaveToPhotos(saveToPhotos);

els.autoDetect.addEventListener('click', () => runAutoDetect());
function onBlurToggled() {
  if (!blurOn()) {
    setTool('select');
    state.cursor = null;
    setStatus(BLUR_OFF_STATUS);
  } else if (state.detectedFor !== state.loadToken) {
    runAutoDetect(); // first time on for this photo
  } else if (state.matteCanvas) {
    setStatus(`${CLICK} the photo to adjust the subject.`);
    ensureDepth();
  } else {
    setStatus(`No subject selected — ${click} on the subject to select it.`, true);
  }
  updateControls();
  drawOverlay();
  render();
}
els.blurEnabled.addEventListener('change', onBlurToggled);
els.blurForeground.addEventListener('change', onBlurToggled);
els.undo.addEventListener('click', undo);
els.undoTop.addEventListener('click', undo);
els.canvas.addEventListener('click', (e) => {
  if (skipCanvasClick) {
    skipCanvasClick = false;
    return;
  }
  if (!state.cropping && state.source && cropSectionShowing()) setCropping(true);
  else pickAt(e);
});
// Double-click inside the crop finishes it (touch double-taps are handled in
// cropPointerDown). Not straight after the click that started cropping.
els.canvas.addEventListener('dblclick', (e) => {
  if (!state.cropping || performance.now() - state.cropStartedAt < 500 || cropHandleAt(e) !== 'move') return;
  e.preventDefault();
  setCropping(false);
});
// While cropping, the canvas drags the crop rectangle instead of painting
// (and on the Crop section of a phone it doesn't paint at all).
els.canvas.addEventListener('pointerdown', (e) => {
  skipCanvasClick = false; // in case the browser sent no click after the last double-tap
  if (state.cropping) cropPointerDown(e);
  else if (!cropSectionShowing()) startStroke(e);
});
els.canvas.addEventListener('pointermove', (e) => (state.cropping ? cropPointerMove(e) : continueStroke(e)));
for (const type of ['pointerup', 'pointercancel']) {
  els.canvas.addEventListener(type, (e) => {
    cropPointerUp(type === 'pointerup' ? e : null);
    endStroke();
  });
}
els.canvas.addEventListener('pointerleave', () => {
  if (state.stroke || state.cropping) return; // pointer capture keeps the stroke going
  state.cursor = null;
  state.pointer = null;
  drawOverlay();
});

// Zoom: a trackpad pinch arrives as a wheel event with ctrlKey set; ⌘/ctrl + a
// mouse wheel zooms too. Two-finger scrolling (or the wheel) pans.
els.viewport.addEventListener(
  'wheel',
  (e) => {
    if (!state.source) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? els.viewport.clientHeight : 1;
    if (e.ctrlKey || e.metaKey) {
      // Pinch deltas are small and continuous; a mouse wheel notch is capped to a gentle step.
      const d = Math.max(-25, Math.min(25, e.deltaY * unit));
      zoomBy(Math.exp(-d / 100), e.clientX, e.clientY);
    } else {
      panBy(e.deltaX * unit, e.deltaY * unit);
    }
  },
  { passive: false },
);
// Middle-button drag pans as well.
els.stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 1 || !state.layout?.zoomed) return;
  e.preventDefault();
  els.stage.setPointerCapture(e.pointerId);
  state.panDrag = { x: e.clientX, y: e.clientY };
  els.stage.classList.add('panning');
});
els.stage.addEventListener('pointermove', (e) => {
  if (!state.panDrag) return;
  panBy(state.panDrag.x - e.clientX, state.panDrag.y - e.clientY);
  state.panDrag = { x: e.clientX, y: e.clientY };
});
for (const type of ['pointerup', 'pointercancel']) {
  els.stage.addEventListener(type, () => {
    if (!state.panDrag) return;
    state.panDrag = null;
    els.stage.classList.remove('panning');
  });
}
els.zoomIn.addEventListener('click', () => zoomStep(1));
els.zoomOut.addEventListener('click', () => zoomStep(-1));
els.zoomLevel.addEventListener('click', () => (state.layout?.zoomed ? zoomFit() : zoomActual()));
api.onMenuZoom(onZoomCommand);

els.toolSelect.addEventListener('click', () => setTool('select'));
els.toolBrush.addEventListener('click', () => setTool('brush'));
els.brushAdd.addEventListener('click', () => setBrushErase(false));
els.brushErase.addEventListener('click', () => setBrushErase(true));
els.brushSize.addEventListener('input', () => setBrushSize(Number(els.brushSize.value)));
for (const slider of [els.brushSize, els.barSize]) {
  slider.addEventListener('pointerdown', () => {
    brushSliderHeld = true;
    showBrushSizePreview();
    drawOverlay();
  });
}
els.barSize.addEventListener('input', () => setBrushSize(Number(els.barSize.value)));
els.barAdd.addEventListener('click', () => setBrushErase(false));
els.barErase.addEventListener('click', () => setBrushErase(true));
els.barMask.addEventListener('click', () => {
  els.showMask.checked = !els.showMask.checked;
  syncMaskButton();
  render();
});
window.addEventListener('pointerup', releaseBrushSlider);
window.addEventListener('pointercancel', releaseBrushSlider);
els.export.addEventListener('click', exportImage);
els.saveToPhotos.addEventListener('click', saveToPhotos);
els.saveBack.addEventListener('click', saveBack);
function syncMaskButton() {
  els.barMask.setAttribute('aria-pressed', String(els.showMask.checked));
}
els.showMask.addEventListener('change', () => {
  syncMaskButton();
  render();
});

els.cropEdit.addEventListener('click', () => setCropping(!state.cropping));
els.cropAspect.addEventListener('change', onAspectChanged);
els.cropOrientation.addEventListener('click', swapCropOrientation);
els.angle.addEventListener('input', onAngleInput);
els.angle.addEventListener('change', () => (state.angleBase = null));
onDoubleActivate(document.querySelector('[data-reset-angle]'), resetAngle);
els.cropCancel.addEventListener('click', () => setCropping(false, { cancel: true }));
els.pickReplace.addEventListener('click', () => setPickMode('replace'));
els.pickAdd.addEventListener('click', () => setPickMode('add'));
els.pickSubtract.addEventListener('click', () => setPickMode('subtract'));
els.rotateLeft.addEventListener('click', () => rotateBy(-1));
els.rotateRight.addEventListener('click', () => rotateBy(1));
els.flipH.addEventListener('click', () => flipAxis('h'));
els.flipV.addEventListener('click', () => flipAxis('v'));
els.geometryReset.addEventListener('click', () => resetGeometry());

els.strength.addEventListener('input', () => {
  els.strengthValue.textContent = els.strength.value;
  els.barStrength.value = els.strength.value;
  render();
});
// The floating blur bars drive the panel's sliders, so every listener on those follows.
for (const [bar, panel] of [
  [els.barStrength, els.strength],
  [els.barForeground, els.foreground],
]) {
  bar.addEventListener('input', () => {
    panel.value = bar.value;
    panel.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
for (const input of [els.autoExposure, els.autoWb]) {
  input.addEventListener('change', () => {
    updateAutoSummary();
    render();
  });
}
els.lookStrength.addEventListener('input', () => {
  els.lookStrengthValue.textContent = els.lookStrength.value;
  render();
});
els.grain.addEventListener('input', () => {
  els.grainValue.textContent = els.grain.value;
  render();
});
function setBokehShape(shape) {
  state.bokehShape = shape;
  for (const [button, value] of [[els.bokehCircle, 'circle'], [els.bokehHexagon, 'hexagon']]) {
    button.classList.toggle('active', value === shape);
    button.setAttribute('aria-checked', String(value === shape));
  }
  render();
}
els.bokehCircle.addEventListener('click', () => setBokehShape('circle'));
els.bokehHexagon.addEventListener('click', () => setBokehShape('hexagon'));
els.foreground.addEventListener('input', () => {
  els.foregroundValue.textContent = els.foreground.value;
  els.barForeground.value = els.foreground.value;
  render();
});
els.falloff.addEventListener('input', () => {
  els.falloffValue.textContent = els.falloff.value;
  render();
});
els.showBlurMap.addEventListener('change', render);
els.bokehHighlights.addEventListener('input', () => {
  els.bokehHighlightsValue.textContent = els.bokehHighlights.value;
  render();
});
els.softness.addEventListener('input', () => {
  els.softnessValue.textContent = els.softness.value;
  rebuildMatte();
});

function setComparing(on) {
  if (state.comparing === on) return;
  state.comparing = on;
  els.compare.classList.toggle('active', on);
  els.barCompare.classList.toggle('active', on);
  render();
}
for (const button of [els.compare, els.barCompare]) {
  button.addEventListener('pointerdown', () => setComparing(true));
  button.addEventListener('pointerleave', () => setComparing(false));
}
window.addEventListener('pointerup', () => setComparing(false));
window.addEventListener('pointercancel', () => setComparing(false));

function setAltDown(down) {
  if (state.altDown === down) return;
  state.altDown = down;
  drawOverlay();
}

window.addEventListener('keydown', (e) => {
  // Typing in a text field (e.g. a preset name) never triggers editor shortcuts.
  if (e.target instanceof HTMLElement && e.target.matches('input[type="text"], textarea')) return;
  setAltDown(e.altKey);
  if (!caps.menus && (e.metaKey || e.ctrlKey) && !e.altKey && menuShortcut(e)) {
    e.preventDefault();
  } else if (e.code === 'Space' && state.source && !e.repeat) {
    e.preventDefault();
    setComparing(true);
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault();
    undo();
  } else if ((e.metaKey || e.ctrlKey) && (e.code === 'BracketLeft' || e.code === 'BracketRight') && state.source) {
    e.preventDefault();
    rotateBy(e.code === 'BracketLeft' ? -1 : 1);
  } else if (state.cropping && (e.key === 'Enter' || e.key === 'Escape')) {
    if (e.target instanceof HTMLSelectElement) return; // the aspect menu uses these keys itself
    e.preventDefault();
    setCropping(false, { cancel: e.key === 'Escape' });
  } else if (!e.metaKey && !e.ctrlKey && state.source) {
    const step = e.shiftKey ? 10 : 5;
    // e.code, so shortcuts work with ⌥ held and on non-US layouts.
    if (e.code === 'KeyC') setCropping(!state.cropping);
    else if (e.code === 'KeyB') setTool('brush');
    else if (e.code === 'KeyV') setTool('select');
    else if (e.code === 'KeyX') setBrushErase(!state.brushErase);
    else if (e.code === 'BracketLeft') setBrushSize(Number(els.brushSize.value) - step);
    else if (e.code === 'BracketRight') setBrushSize(Number(els.brushSize.value) + step);
  }
});
/** In a browser there's no app menu: handle its shortcuts here. True if `e` was one. */
function menuShortcut(e) {
  const key = e.key.toLowerCase();
  if (key === 'o' && !e.shiftKey) {
    openViaDialog();
    return true;
  }
  if (!state.source) return false;
  if ((key === 's' && !e.shiftKey) || (key === 'e' && e.shiftKey)) exportImage();
  else if (key === '=' || key === '+') onZoomCommand('in');
  else if (key === '-' || key === '_') onZoomCommand('out');
  else if (key === '0') onZoomCommand('fit');
  else if (key === '1') onZoomCommand('actual');
  else return false;
  return true;
}

window.addEventListener('keyup', (e) => {
  setAltDown(e.altKey);
  if (e.code === 'Space') setComparing(false);
});
window.addEventListener('blur', () => {
  setComparing(false);
  setAltDown(false);
});

// Drag and drop.
['dragenter', 'dragover'].forEach((type) =>
  window.addEventListener(type, (e) => {
    e.preventDefault();
    els.viewport.classList.add('drag-over');
  }),
);
['dragleave', 'drop'].forEach((type) =>
  window.addEventListener(type, (e) => {
    e.preventDefault();
    if (type === 'drop' || e.relatedTarget === null) els.viewport.classList.remove('drag-over');
  }),
);
// Formats the browser engine can't decode; the native helper converts them.
const NATIVE_FORMATS = /\.(heic|heif|tiff?)$/i;

window.addEventListener('drop', async (e) => {
  const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/') || NATIVE_FORMATS.test(f.name));
  if (!file) return;
  setHandedOver(null);
  if (NATIVE_FORMATS.test(file.name)) {
    const image = await api.loadDroppedFile(file);
    if (image.ok) await loadBlob(new Blob([image.data]), image.name);
    else showToast(`Couldn’t open “${file.name}”: ${image.message}`, { error: true, duration: 6000 });
    return;
  }
  api.photoDropped(file);
  loadBlob(file, file.name);
});

new ResizeObserver(render).observe(els.viewport);

// Collapsible sidebar sections remember whether they're open between launches.
const PANELS_KEY = 'collapsedPanels';
function restorePanels() {
  let collapsed = [];
  try {
    collapsed = JSON.parse(localStorage.getItem(PANELS_KEY) ?? '[]');
  } catch {
    collapsed = [];
  }
  for (const panel of document.querySelectorAll('details.panel')) {
    if (collapsed.includes(panel.dataset.panel)) panel.open = false;
    panel.addEventListener('toggle', () => {
      if (phoneLayout.matches) return; // the phone's tabs open panels themselves
      const closed = [...document.querySelectorAll('details.panel:not([open])')].map((p) => p.dataset.panel);
      localStorage.setItem(PANELS_KEY, JSON.stringify(closed));
    });
  }
}

restorePanels();
// ---------- Hiding the controls (phone layout) ----------

const sheetHandle = document.querySelector('.sheet-handle');
const appEl = document.querySelector('.app');
const controlsHidden = () => appEl.classList.contains('controls-hidden');

/** Hides or shows the controls below the photo; the photo takes their space. */
function setControlsHidden(hidden) {
  appEl.classList.toggle('controls-hidden', hidden);
  sheetHandle.setAttribute('aria-expanded', String(!hidden));
  sheetHandle.setAttribute('aria-label', hidden ? 'Show controls' : 'Hide controls');
}

// How far a finger has to travel, mostly vertically, to count as a swipe.
const SWIPE_MIN = 40;

/**
 * Calls onSwipe('up' | 'down') for a mostly vertical swipe that starts on el.
 * Touch events rather than pointer events: they keep coming while the
 * browser scrolls, where pointer events are cancelled.
 * @param {(e: TouchEvent) => boolean} [accept] whether a touch may start a swipe
 */
function onVerticalSwipe(el, onSwipe, accept = () => true) {
  let start = null;
  el.addEventListener('touchstart', (e) => {
    start = e.touches.length === 1 && accept(e) ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    start = null;
    if (Math.abs(dy) >= SWIPE_MIN && Math.abs(dy) > 2 * Math.abs(dx)) onSwipe(dy > 0 ? 'down' : 'up');
  }, { passive: true });
  el.addEventListener('touchcancel', () => (start = null), { passive: true });
}

function setUpControlsSheet(scroller, tabs) {
  let swiped = false;
  sheetHandle.addEventListener('click', () => {
    // A swipe on the handle also ends in a click; it has already been handled.
    if (swiped) swiped = false;
    else setControlsHidden(!controlsHidden());
  });
  onVerticalSwipe(sheetHandle, (dir) => {
    swiped = true;
    setTimeout(() => (swiped = false), 400);
    setControlsHidden(dir === 'down');
  });
  // Pulling the controls down from the top of their scroll hides them too,
  // unless the finger is on a slider or menu.
  onVerticalSwipe(
    scroller,
    (dir) => dir === 'down' && scroller.scrollTop <= 0 && setControlsHidden(true),
    (e) => scroller.scrollTop <= 0 && !e.target.closest('input, select, textarea'),
  );
  // Swiping up from the tab bar brings them back.
  const tabBar = tabs[0]?.parentElement;
  if (tabBar) onVerticalSwipe(tabBar, (dir) => dir === 'up' && setControlsHidden(false));
  // Leaving the phone layout always shows them (the sidebar has no handle).
  phoneLayout.addEventListener('change', () => phoneLayout.matches || setControlsHidden(false));
}

setUpTabs();
setUpPlatformControls();
buildLookButtons();
buildManualSliders();
els.manualReset.addEventListener('click', () => resetManual());
updateControls();
reportInterruptedStep();
warmUp();

// ---------- Touch gestures ----------
// Two fingers move the photo, and zoom it once they spread or pinch (they also
// cancel a brush stroke or crop drag the first finger just started). Zoomed in,
// one finger pans with the Select tool; a tap still selects. Handled in the
// capture phase, so the canvas's own handlers never see the fingers of a gesture.

const touches = new Map(); // pointerId -> { x, y, x0, y0 }
// { kind: 'pinch', dist, mid, startDist, zooming } | { kind: 'pan' } | { kind: 'done' }
let gesture = null;
let suppressClick = false;
// How much two fingers have to spread or pinch before they zoom as well as
// move, so a two-finger drag moves the photo without nudging the zoom.
const PINCH_START = 0.12;

// Safari's own pinch-zoom events: keep them from zooming the page instead.
for (const type of ['gesturestart', 'gesturechange']) els.viewport.addEventListener(type, (e) => e.preventDefault());

// Shown once, the first time someone paints with a finger on a zoomed-in photo.
const TWO_FINGER_TIP_KEY = 'twoFingerTipShown';
function showTwoFingerTip() {
  if (localStorage.getItem(TWO_FINGER_TIP_KEY)) return;
  localStorage.setItem(TWO_FINGER_TIP_KEY, '1');
  showToast('Tip: drag with two fingers to move the photo while painting. Spread or pinch them to zoom.', { duration: 7000 });
}

function touchPair() {
  const [a, b] = [...touches.values()];
  return { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mid: [(a.x + b.x) / 2, (a.y + b.y) / 2] };
}

/** A second finger arrived: undo what the first one started. */
function cancelPointerAction() {
  if (state.stroke) {
    const entry = state.history.pop(); // pushed when the stroke started
    if (entry) state.paint = entry.paint;
    state.stroke = null;
    updateControls();
  }
  if (state.cropDrag) {
    state.geom = { ...state.geom, crop: state.cropDrag.start };
    state.cropDrag = null;
  }
  state.cursor = null;
  drawOverlay();
}

els.viewport.addEventListener(
  'pointerdown',
  (e) => {
    // Fingers on the floating bars work their sliders and buttons, never pinch or pan.
    const onBar = [els.brushBar, els.blurBarBg, els.blurBarFg].some((bar) => bar.contains(e.target));
    if (e.pointerType !== 'touch' || !state.source || onBar) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
    if (touches.size === 1) {
      gesture = null;
      suppressClick = false;
      return;
    }
    e.stopPropagation();
    if (touches.size === 2 && gesture?.kind !== 'done') {
      cancelPointerAction();
      suppressClick = true;
      const pair = touchPair();
      gesture = { kind: 'pinch', ...pair, startDist: pair.dist, zooming: false };
    }
  },
  { capture: true },
);

els.viewport.addEventListener(
  'pointermove',
  (e) => {
    const t = touches.get(e.pointerId);
    if (!t) return;
    const dx = e.clientX - t.x;
    const dy = e.clientY - t.y;
    t.x = e.clientX;
    t.y = e.clientY;
    if (gesture?.kind === 'pinch' && touches.size >= 2) {
      e.stopPropagation();
      const { dist, mid } = touchPair();
      if (!gesture.zooming && Math.abs(dist / gesture.startDist - 1) > PINCH_START) {
        gesture.zooming = true;
        gesture.dist = dist; // zoom from here, without a jump
      }
      if (gesture.zooming) zoomBy(dist / gesture.dist, mid[0], mid[1]);
      panBy(gesture.mid[0] - mid[0], gesture.mid[1] - mid[1]);
      gesture.dist = dist;
      gesture.mid = mid;
    } else if (gesture) {
      e.stopPropagation(); // a pan in progress, or the finger left over from a pinch
      if (gesture.kind === 'pan') panBy(-dx, -dy);
    } else if (
      touches.size === 1 &&
      state.tool === 'select' &&
      !state.cropping &&
      state.layout?.zoomed &&
      Math.hypot(e.clientX - t.x0, e.clientY - t.y0) > TAP_SLOP
    ) {
      // One finger dragging a zoomed-in photo pans it (and isn't a tap).
      e.stopPropagation();
      gesture = { kind: 'pan' };
      suppressClick = true;
      panBy(t.x0 - e.clientX, t.y0 - e.clientY);
    }
  },
  { capture: true },
);

for (const type of ['pointerup', 'pointercancel']) {
  els.viewport.addEventListener(
    type,
    (e) => {
      if (!touches.delete(e.pointerId)) return;
      if (gesture) e.stopPropagation();
      // The finger left over from a pinch doesn't start anything until it's lifted too.
      if (touches.size > 0 && gesture) gesture = { kind: 'done' };
      if (touches.size === 0) gesture = null;
    },
    { capture: true },
  );
}

// A pan or pinch ends with a click on the photo; it isn't a selection.
els.viewport.addEventListener(
  'click',
  (e) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.stopPropagation();
    e.preventDefault();
  },
  { capture: true },
);

// ---------- Phone layout ----------
// Narrow screens show one section at a time, chosen from tabs along the bottom.

function setUpTabs() {
  const tabs = [...document.querySelectorAll('.tab')];
  const scroller = document.querySelector('.sidebar-scroll');
  function select(name) {
    if (!document.querySelector(`details.panel[data-panel="${name}"]`)) name = 'blur';
    // Leaving the crop section applies the crop (its Done button is out of sight).
    if (state.cropping && name !== 'crop') setCropping(false);
    for (const tab of tabs) tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
    document.querySelector('.app').dataset.tab = name; // the brush bar shows in Subject only
    drawOverlay(); // so does the brush (see subjectSectionShowing)
    for (const panel of document.querySelectorAll('details.panel')) {
      const active = panel.dataset.panel === name;
      panel.classList.toggle('tab-active', active);
      if (active && phoneLayout.matches) panel.open = true;
    }
    scroller.scrollTop = 0;
    localStorage.setItem(TAB_KEY, name);
  }
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      // While the controls are hidden, a tab brings them back; tapping the
      // section that's already showing hides them again.
      if (controlsHidden()) setControlsHidden(false);
      else if (phoneLayout.matches && tab.getAttribute('aria-selected') === 'true') return setControlsHidden(true);
      select(tab.dataset.tab);
    });
  }
  setUpControlsSheet(scroller, tabs);
  select(localStorage.getItem(TAB_KEY) ?? 'blur');
  // Rotating into the phone layout opens the chosen section if it was collapsed.
  phoneLayout.addEventListener('change', () => select(localStorage.getItem(TAB_KEY) ?? 'blur'));
}

/** Hides what this platform can't do and labels Export for how it delivers. */
function setUpPlatformControls() {
  if (caps.saveToPhotos !== 'native') els.saveToPhotos.hidden = true; // Export's share sheet saves to Photos
  if (caps.exportMode === 'share') {
    els.export.textContent = 'Share';
    els.export.title = 'Share or save the edited photo (Save Image adds it to Photos)';
  } else if (caps.exportMode === 'download') {
    els.export.textContent = 'Download';
    els.export.title = 'Download the edited photo as a JPEG (⌘S)';
  }
  if (!caps.menus) {
    els.open.title = 'Open Image (⌘O)';
    els.zoomIn.title = 'Zoom in (⌘+)';
    els.zoomOut.title = 'Zoom out (⌘−)';
  }
}
