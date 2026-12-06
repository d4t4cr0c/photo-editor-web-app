// Depth-aware blur: turns an estimated depth map into how blurred each pixel
// should be, like a real lens focused on the subject.
//
// The depth model (Depth Anything V2, via the native helper) outputs relative
// inverse depth ("disparity"): larger is closer, with an unknown scale and
// offset. That is exactly what a lens needs: the blur circle of a point is
// proportional to |disparity − disparity of the focus plane|, so the unknown
// offset cancels and the unknown scale is normalised away below.
//
// The result is a signed "circle of confusion" map in units of the maximum blur
// radius: > 0 behind the focus plane, < 0 in front of it, 0 in focus.

import { guidedFilter } from './mask.js';

/** Bilinear resize of a single-channel Float32 map. */
export function resizeMap(src, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ((y + 0.5) * sh) / dh - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(sw - 1, Math.max(0, ((x + 0.5) * sw) / dw - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * dw + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

function percentile(values, p) {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
}

/**
 * Depth map at working resolution, normalised to [0, 1] (robustly, ignoring
 * outliers) and snapped to the photo's edges with a guided filter, since the
 * model works at low resolution.
 * @param {Float32Array} raw model output (dw x dh)
 * @param {Float32Array} guide luminance of the photo at (w, h)
 */
export function prepareDepth(raw, dw, dh, guide, w, h) {
  const up = resizeMap(raw, dw, dh, w, h);
  const lo = percentile(up, 0.005);
  const hi = percentile(up, 0.995);
  const span = Math.max(1e-6, hi - lo);
  for (let i = 0; i < up.length; i++) up[i] = Math.min(1, Math.max(0, (up[i] - lo) / span));
  const radius = Math.max(2, Math.round(Math.max(w, h) / 200));
  return guidedFilter(guide, up, w, h, radius, 1e-4);
}

/**
 * Disparity of the focus plane: the median depth inside the subject (weighted
 * by the matte), or of the centre of the frame when nothing is selected.
 */
export function focusDepth(depth, matte, w, h) {
  const values = [];
  if (matte) {
    for (let i = 0; i < depth.length; i++) if (matte[i] > 0.5) values.push(depth[i]);
  }
  if (values.length < depth.length * 0.002) {
    values.length = 0;
    for (let y = Math.floor(h * 0.4); y < h * 0.6; y++) {
      for (let x = Math.floor(w * 0.4); x < w * 0.6; x++) values.push(depth[y * w + x]);
    }
  }
  return percentile(values, 0.5);
}

export const FOREGROUND_MAX = 1; // foreground blur cap, relative to the full blur radius
const IN_FOCUS_DEPTH = 0.04; // depth tolerance around the focus plane that stays sharp
// Selected-subject pixels count as "at the focus plane" within this depth difference.
const SUBJECT_DEPTH_RANGE = [0.1, 0.2];

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Signed blur amount per pixel, in units of the maximum (background) radius:
 *   > 0 behind the focus plane (up to 1 for the far background),
 *   < 0 in front of it (up to −FOREGROUND_MAX),
 *   0 in focus.
 * What stays sharp regardless of depth estimates:
 *   - `sharp`: areas the user deliberately marked (e.g. brush strokes), always;
 *   - `matte`: the selected subject, where it is near the focus plane. Selected
 *     things far from it (a table in front of a person) still blur, because
 *     detection often lumps them in with the subject;
 *   - `subject`: the part of the selection known to be the subject (people found
 *     by the person model, objects the user clicked), at any depth, as far as the
 *     matte covers it. People span a range of depths (two people, one behind the
 *     other, or arms reaching forward), so the focus plane alone can't keep them sharp.
 * The background and the foreground are scaled separately: relative depth from
 * a single photo is reliable in order but not in proportion between near and
 * far, so the far background (2nd percentile) gets the full blur and the nearest
 * objects (98th percentile) get `foreground` × the full blur.
 * `falloff` (0–1) shapes how quickly blur ramps up with distance from the focus
 * plane: 0 is proportional to the depth difference (what optics give), higher
 * values make objects only a little in front of or behind the subject blur much
 * sooner, while the far background and nearest objects keep their full blur.
 * `blur`: areas the user marked to blur (e.g. erase strokes) get at least that
 * much background blur, whatever the depth estimate says.
 * `background` and `foreground` (0–1) scale each side, so background and
 * foreground blur can have their own strengths (or be off).
 * @param {{background?: number, foreground?: number, falloff?: number, sharp?: Float32Array|null, subject?: Float32Array|null, blur?: Float32Array|null}} opts
 */
export function circleOfConfusion(depth, matte, focus, { background = 1, foreground = 1, falloff = 0, sharp = null, subject = null, blur = null } = {}) {
  const far = Math.min(focus - 0.05, percentile(depth, 0.02));
  const near = Math.max(focus + 0.05, percentile(depth, 0.98));
  const span = Math.max(0.05, focus - far);
  const nearSpan = Math.max(0.05, near - focus);
  const fgMax = Math.min(FOREGROUND_MAX, Math.max(0, foreground));
  const bgMax = Math.min(1, Math.max(0, background));
  const gamma = falloffExponent(falloff);
  const coc = new Float32Array(depth.length);
  for (let i = 0; i < depth.length; i++) {
    let d = depth[i] - focus;
    // A small dead zone keeps the whole subject plane sharp (people aren't flat).
    d = Math.sign(d) * Math.max(0, Math.abs(d) - IN_FOCUS_DEPTH);
    let c;
    if (d > 0) c = -(Math.min(1, d / (nearSpan - IN_FOCUS_DEPTH)) ** gamma) * fgMax; // in front
    else c = (Math.min(1, -d / (span - IN_FOCUS_DEPTH)) ** gamma) * bgMax; // behind
    const nearFocus = 1 - smoothstep(SUBJECT_DEPTH_RANGE[0], SUBJECT_DEPTH_RANGE[1], Math.abs(depth[i] - focus));
    const inSubject = Math.max(nearFocus, subject ? subject[i] : 0);
    const keep = Math.max(sharp ? sharp[i] : 0, (matte ? matte[i] : 0) * inSubject);
    c *= 1 - keep;
    const forced = blur ? blur[i] : 0;
    if (forced > 0) c = c < 0 ? Math.min(c, -forced * fgMax) : Math.max(c, forced * bgMax);
    coc[i] = c + 0; // + 0 turns -0 into 0
  }
  return coc;
}

/** Exponent applied to the normalised depth difference for a falloff of 0–1 (1 → 0.3). */
export function falloffExponent(falloff) {
  return 0.3 ** Math.min(1, Math.max(0, falloff));
}

/**
 * Blur levels (relative radius) the renderer composites: each pixel's blur is
 * spread over the two nearest levels with linear weights that sum to 1.
 */
export const BLUR_LEVELS = [0, 0.125, 0.25, 0.5, 1];

/** Weight of `level` for a pixel whose |coc| is `m` (tent between neighbouring levels). */
export function levelWeight(m, level) {
  const L = BLUR_LEVELS;
  const v = Math.min(L[L.length - 1], Math.max(0, m));
  const i = L.indexOf(level);
  const prev = i > 0 ? L[i - 1] : null;
  const next = i < L.length - 1 ? L[i + 1] : null;
  if (v === level) return 1;
  if (prev !== null && v > prev && v < level) return (v - prev) / (level - prev);
  if (next !== null && v > level && v < next) return (next - v) / (next - level);
  return 0;
}
