// Canvas-side rendering: turns a photo + subject matte into a background-blurred image.
import { compositeBlur } from './mask.js';
import { gradePixels, applyGrain } from './film.js';
import { bokehRadius } from './bokeh.js';
import { BLUR_LEVELS } from './depth.js';

function makeCanvas(w, h) {
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/** Blur radius in output pixels for a 0–100 strength, relative to image size. */
export function blurSigma(strength, w, h) {
  return (strength / 100) * Math.max(w, h) * 0.03;
}

/** Draws `source` scaled into a new canvas of the given size. */
export function drawScaled(source, w, h) {
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Encodes a [0, 1] matte as the alpha channel of a canvas so it can be scaled by drawImage. */
export function matteToCanvas(matte, w, h) {
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  for (let i = 0, j = 0; i < matte.length; i++, j += 4) {
    img.data[j] = 255;
    img.data[j + 1] = 255;
    img.data[j + 2] = 255;
    img.data[j + 3] = Math.round(matte[i] * 255);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Renders the background-blurred result at (w, h).
 * @param {CanvasImageSource} source - the original photo (any resolution).
 * @param {OffscreenCanvas} matteCanvas - subject matte in the alpha channel (any resolution).
 * @param {number} strength - blur strength 0–100.
 * @returns {OffscreenCanvas}
 */
export function renderBlur(source, matteCanvas, w, h, strength) {
  const sharp = makeCanvas(w, h);
  sharp.ctx.drawImage(source, 0, 0, sharp.canvas.width, sharp.canvas.height);
  const width = sharp.canvas.width;
  const height = sharp.canvas.height;

  const sigma = blurSigma(strength, width, height);
  if (sigma < 0.5 || !matteCanvas) return sharp.canvas;

  // Matte scaled to output size.
  const matte = makeCanvas(width, height);
  matte.ctx.drawImage(matteCanvas, 0, 0, width, height);
  const matteRGBA = matte.ctx.getImageData(0, 0, width, height).data;
  const matteAlpha = new Uint8ClampedArray(width * height);
  for (let i = 0, j = 3; i < matteAlpha.length; i++, j += 4) matteAlpha[i] = matteRGBA[j];

  // Background only: punch the subject out of the photo.
  const bgLayer = makeCanvas(width, height);
  bgLayer.ctx.drawImage(sharp.canvas, 0, 0);
  bgLayer.ctx.globalCompositeOperation = 'destination-out';
  bgLayer.ctx.drawImage(matte.canvas, 0, 0);

  // Blurring a layer with holes in it and reading it back unpremultiplied
  // gives each pixel the average colour of nearby *background* pixels, so the
  // subject doesn't smear a halo into the blurred background.
  const bgBlur = makeCanvas(width, height);
  bgBlur.ctx.filter = `blur(${sigma}px)`;
  bgBlur.ctx.drawImage(bgLayer.canvas, 0, 0);

  const fullBlur = makeCanvas(width, height);
  fullBlur.ctx.filter = `blur(${sigma}px)`;
  fullBlur.ctx.drawImage(sharp.canvas, 0, 0);

  const sharpData = sharp.ctx.getImageData(0, 0, width, height);
  compositeBlur(
    sharpData.data,
    bgBlur.ctx.getImageData(0, 0, width, height).data,
    fullBlur.ctx.getImageData(0, 0, width, height).data,
    matteAlpha,
    sharpData.data,
  );
  sharp.ctx.putImageData(sharpData, 0, 0);
  return sharp.canvas;
}

/** Tinted silhouette of the subject, for the "Show subject" overlay. */
export function renderMatteOverlay(matteCanvas, w, h, color) {
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.drawImage(matteCanvas, 0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

// ---------- Lens blur ----------

/**
 * Background blur shaped like a lens aperture (GPU), or the Gaussian blur above
 * when the GPU path isn't available.
 * @param {import('./bokeh.js').LensBlurGL|null} lens
 * @param {CanvasImageSource & {width: number, height: number}} sharp photo already at (w, h)
 */
export function renderLensBlur(lens, sharp, matteCanvas, w, h, { strength, shape, highlights }) {
  const radius = bokehRadius(strength, w, h);
  if (radius < 1) return drawScaled(sharp, w, h);
  if (!lens || !lens.canRender(w, h)) return renderBlur(sharp, matteCanvas, w, h, strength);
  const out = lens.render(sharp, matteCanvas, w, h, { radius, shape, highlights });
  // The GPU canvas is shared; keep a private copy (GPU-backed, so this is cheap).
  const copy = new OffscreenCanvas(w, h);
  copy.getContext('2d').drawImage(out, 0, 0);
  return copy;
}

/**
 * Depth-aware lens blur (GPU): blur grows with distance from the focus plane,
 * in front of the subject as well as behind it. `coc` comes from depth.js.
 */
export function renderDepthLensBlur(lens, sharp, coc, w, h, { strength, shape, highlights }) {
  const radius = bokehRadius(strength, w, h);
  if (radius < 1) return drawScaled(sharp, w, h);
  const out = lens.renderDepth(sharp, coc, w, h, { radius, shape, highlights, levels: BLUR_LEVELS });
  const copy = new OffscreenCanvas(w, h);
  copy.getContext('2d').drawImage(out, 0, 0);
  return copy;
}

// ---------- Film: colour LUT, halation, grain ----------

const HALATION_TINT = [1, 0.32, 0.12]; // light scattering back through the red-sensitive layer

/**
 * Halation glow source: bright highlights, tinted red-orange and blurred, at
 * half resolution (the glow is soft anyway). Composited with a screen blend.
 */
export function makeGlow(base) {
  const w = base.width;
  const h = base.height;
  const sw = Math.max(1, Math.ceil(w / 2));
  const sh = Math.max(1, Math.ceil(h / 2));
  const small = makeCanvas(sw, sh);
  small.ctx.drawImage(base, 0, 0, sw, sh);
  const img = small.ctx.getImageData(0, 0, sw, sh);
  const d = img.data;
  for (let p = 0; p < d.length; p += 4) {
    const L = (0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]) / 255;
    const t = Math.min(1, Math.max(0, (L - 0.82) / 0.18)); // only near-clipped highlights
    const k = t * t * (3 - 2 * t) * 255;
    d[p] = HALATION_TINT[0] * k;
    d[p + 1] = HALATION_TINT[1] * k;
    d[p + 2] = HALATION_TINT[2] * k;
    d[p + 3] = 255;
  }
  small.ctx.putImageData(img, 0, 0);

  const glow = makeCanvas(sw, sh);
  // Blurring spreads a small light's energy thin; brightness() restores it so a
  // visible fringe forms around lights rather than a faint wash.
  glow.ctx.filter = `blur(${Math.max(1, (Math.max(w, h) * 0.008) / 2)}px) brightness(3)`;
  glow.ctx.drawImage(small.canvas, 0, 0);
  return glow.canvas;
}

/** CPU fallback: LUT, halation and grain with canvas 2D + JS. */
function renderFilmCPU(base, { lut, glow, halation, grainAmount, grain, mono, manual }) {
  const { canvas, ctx } = makeCanvas(base.width, base.height);
  ctx.drawImage(base, 0, 0);
  let img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  gradePixels(img.data, lut, manual?.settings ?? null, manual?.local ?? null, canvas.width);
  ctx.putImageData(img, 0, 0);
  if (glow && halation > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(1, halation);
    ctx.drawImage(glow, 0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  if (grainAmount > 0) {
    img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyGrain(img.data, grain, grainAmount, mono);
    ctx.putImageData(img, 0, 0);
  }
  return canvas;
}

/**
 * Colour grade + halation + grain. Uses the GPU renderer when available.
 * @param {import('./gl.js').FilmGL|null} gpu
 * @param {{copy?: boolean}} opts copy=true returns a private canvas (the GPU
 *   canvas is shared and overwritten by the next render).
 */
export function renderFilm(gpu, base, opts) {
  if (gpu && gpu.canRender(base.width, base.height)) {
    const out = gpu.render(base, opts);
    if (!opts.copy) return out;
    const { canvas, ctx } = makeCanvas(out.width, out.height);
    ctx.drawImage(out, 0, 0);
    return canvas;
  }
  return renderFilmCPU(base, opts);
}
