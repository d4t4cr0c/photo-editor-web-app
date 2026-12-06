// Colour correction and film emulation. Pure math, no DOM, so it can be unit tested in Node.
//
// Pipeline for one colour (baked into a 3D LUT, so it runs once per grid point, not per pixel):
//   sRGB in → linear → [auto: black point, Bradford white balance, exposure]
//          → [look: stock white balance → OKLab colour work → gamut map → sRGB → tone curve]
//          → mix(auto-only, look, strength)
// Grain and halation are spatial, so they're applied separately on the rendered pixels.

// ---------- Colour space basics ----------

import { boxMean } from './mask.js';

export function srgbToLinear(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** Linear sRGB → OKLab (Björn Ottosson). */
export function linearToOklab(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab → linear sRGB (may be out of [0, 1]). */
export function oklabToLinear(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function luminanceLinear(r, g, b) {
  return 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
}

function inGamut([r, g, b], eps = 1e-4) {
  return r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;
}

/** OKLab → linear sRGB, reducing chroma (keeping lightness and hue) until it fits the gamut. */
export function oklabToLinearGamutMapped(L, a, b) {
  const Lc = Math.min(1, Math.max(0, L));
  let rgb = oklabToLinear(Lc, a, b);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 14; i++) {
      const k = (lo + hi) / 2;
      if (inGamut(oklabToLinear(Lc, a * k, b * k))) lo = k;
      else hi = k;
    }
    rgb = oklabToLinear(Lc, a * lo, b * lo);
  }
  return rgb.map((v) => Math.min(1, Math.max(0, v)));
}

// ---------- 3x3 matrices ----------

const SRGB_TO_XYZ = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
];
const BRADFORD = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];

function matMul(A, B) {
  return A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
}

function matVec(M, [x, y, z]) {
  return [
    M[0][0] * x + M[0][1] * y + M[0][2] * z,
    M[1][0] * x + M[1][1] * y + M[1][2] * z,
    M[2][0] * x + M[2][1] * y + M[2][2] * z,
  ];
}

function matInv(M) {
  const [[a, b, c], [d, e, f], [g, h, i]] = M;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}

const RGB_TO_LMS = matMul(BRADFORD, SRGB_TO_XYZ);
const LMS_TO_RGB = matInv(RGB_TO_LMS);
const IDENTITY = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/**
 * Bradford chromatic adaptation in linear sRGB: maps colours lit by `from`
 * (an RGB white estimate) to how they'd look under `to`. Both are normalised
 * to equal luminance first, so the adaptation doesn't change exposure.
 */
export function adaptationMatrix(from, to) {
  const norm = (c) => {
    const y = luminanceLinear(...c);
    return c.map((v) => v / y);
  };
  const src = matVec(RGB_TO_LMS, norm(from));
  const dst = matVec(RGB_TO_LMS, norm(to));
  const gain = [
    [dst[0] / src[0], 0, 0],
    [0, dst[1] / src[1], 0],
    [0, 0, dst[2] / src[2]],
  ];
  return matMul(LMS_TO_RGB, matMul(gain, RGB_TO_LMS));
}

// ---------- Monotone tone curves ----------

/** Fritsch–Carlson monotone cubic through [x, y] points, tabulated for fast lookup. */
export function makeCurve(points, size = 4096) {
  const n = points.length;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const d = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }

  const table = new Float32Array(size);
  let seg = 0;
  for (let k = 0; k < size; k++) {
    const x = k / (size - 1);
    while (seg < n - 2 && x > xs[seg + 1]) seg++;
    const h = xs[seg + 1] - xs[seg];
    const t = (x - xs[seg]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    table[k] =
      (2 * t3 - 3 * t2 + 1) * ys[seg] +
      (t3 - 2 * t2 + t) * h * m[seg] +
      (-2 * t3 + 3 * t2) * ys[seg + 1] +
      (t3 - t2) * h * m[seg + 1];
  }
  return table;
}

function sampleCurve(table, v) {
  const x = Math.min(1, Math.max(0, v)) * (table.length - 1);
  const i = Math.floor(x);
  if (i >= table.length - 1) return table[table.length - 1];
  return table[i] + (table[i + 1] - table[i]) * (x - i);
}

// ---------- Per-hue adjustments ----------

const HUE_ANCHORS = [
  ['red', 29],
  ['orange', 60], // also skin tones
  ['yellow', 105],
  ['green', 140],
  ['cyan', 195],
  ['blue', 245],
  ['purple', 300],
  ['magenta', 335],
];

/** Smooth (cosine) interpolation of a look's per-hue settings around the hue circle. */
function hueAdjust(look, hueDeg) {
  const h = ((hueDeg % 360) + 360) % 360;
  let i = HUE_ANCHORS.length - 1;
  for (let k = 0; k < HUE_ANCHORS.length; k++) {
    if (HUE_ANCHORS[k][1] <= h) i = k;
  }
  const j = (i + 1) % HUE_ANCHORS.length;
  const h0 = HUE_ANCHORS[i][1];
  let h1 = HUE_ANCHORS[j][1];
  let hh = h;
  if (h1 <= h0) h1 += 360;
  if (hh < h0) hh += 360;
  const t = (1 - Math.cos(Math.PI * ((hh - h0) / (h1 - h0)))) / 2;
  const A = look.hue?.[HUE_ANCHORS[i][0]] ?? {};
  const B = look.hue?.[HUE_ANCHORS[j][0]] ?? {};
  const mix = (x, y) => x + (y - x) * t;
  return {
    shift: mix(A.shift ?? 0, B.shift ?? 0),
    sat: mix(A.sat ?? 1, B.sat ?? 1),
    light: mix(A.light ?? 0, B.light ?? 0),
  };
}

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// ---------- Auto correction ----------

/** OKLab a/b of a linear colour after scaling it to mid-grey luminance (brightness-independent). */
function normalizedAB([r, g, b]) {
  const y = luminanceLinear(r, g, b);
  if (y <= 0) return [0, 0];
  const k = 0.18 / y;
  const [, a, bb] = linearToOklab(Math.max(0, r * k), Math.max(0, g * k), Math.max(0, b * k));
  return [a, bb];
}

const NEUTRAL = [1, 1, 1];
// Direction of daylight/blackbody colour change in OKLab a/b (warm = positive), unit length.
const DAYLIGHT_AXIS = (() => {
  const v = [0.15, 1];
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l];
})();
const OFF_AXIS_FACTOR = 0.35;
// Linear median luminance considered normally exposed (≈ sRGB 0.29–0.68).
// Bright photos (snow, beaches, a frame full of yellow petals) are usually
// intended, and darkening a JPEG turns clipped whites grey, so the upper bound
// only catches genuinely washed-out images.
const MEDIAN_RANGE = [0.07, 0.42];

/**
 * Measures a photo and returns gentle corrections:
 *  - white balance: estimates the light's colour from the bright near-neutral
 *    surfaces that agree with each other, then partially adapts towards D65
 *    with Bradford.
 *    Strong casts (sunsets, tungsten interiors) are mostly kept, as they're
 *    usually intended.
 *  - exposure: nudges the median towards a normal mid-tone, ±0.4 EV at most,
 *    never pushing highlights into clipping.
 * `whiteBalanceFrom` reuses the white balance of another measurement (the
 * whole photo, when these pixels are a crop of it): the light is the same
 * everywhere, and the whole frame has more neutral surfaces to judge it by,
 * while exposure is about what's in the frame.
 * @param {Uint8ClampedArray} rgba
 * @param {{whiteBalanceFrom?: object}} [options]
 */
export function analyzeImage(rgba, w, h, { whiteBalanceFrom = null } = {}) {
  const total = w * h;
  const stride = Math.max(1, Math.floor(Math.sqrt(total / 250000)));
  const samples = [];
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      const j = (y * w + x) * 4;
      samples.push(srgbToLinear(rgba[j] / 255), srgbToLinear(rgba[j + 1] / 255), srgbToLinear(rgba[j + 2] / 255));
    }
  }
  const n = samples.length / 3;

  const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(p * (arr.length - 1))))];

  // White balance, white-patch style: the light's colour shows most reliably in
  // bright surfaces that should be white or grey (walls, clouds, paper, shirts).
  // Take the brightest unclipped pixels, find the colour cluster nearest to
  // neutral (mean-shift starting from "the camera got it right"), and only
  // correct when that cluster is well supported. Starting from neutral rather
  // than iterating towards the dominant colour stops a brown or cream subject
  // from being mistaken for a warm cast.
  const lum = new Float32Array(n);
  const cand = [];
  let clippedWhite = 0;
  for (let i = 0; i < n; i++) {
    const r = samples[3 * i];
    const g = samples[3 * i + 1];
    const b = samples[3 * i + 2];
    lum[i] = luminanceLinear(r, g, b);
    if (Math.min(r, g, b) >= 0.955) clippedWhite++; // all three channels at ≥ 250/255
    if (Math.max(r, g, b) < 0.985 && lum[i] > 0.02) cand.push(i);
  }
  cand.sort((i, j) => lum[j] - lum[i]);
  const bright = cand.slice(0, Math.max(1, Math.floor(cand.length * 0.2)));
  const ab = bright.map((i) => normalizedAB([samples[3 * i], samples[3 * i + 1], samples[3 * i + 2]]));

  const SIGMA = 0.025;
  let center = [0, 0];
  for (let iter = 0; iter < 12; iter++) {
    let sa = 0;
    let sb = 0;
    let sw = 0;
    for (const [pa, pb] of ab) {
      const wgt = Math.exp(-((pa - center[0]) ** 2 + (pb - center[1]) ** 2) / SIGMA ** 2);
      sa += pa * wgt;
      sb += pb * wgt;
      sw += wgt;
    }
    if (sw < 1e-6) break;
    center = [sa / sw, sb / sw];
  }

  // Illuminant = average colour of the pixels in that cluster.
  let estimate = [...NEUTRAL];
  let support = 0;
  if (bright.length > 0 && cand.length > 0) {
    const est = [0, 0, 0];
    bright.forEach((i, k) => {
      const d2 = (ab[k][0] - center[0]) ** 2 + (ab[k][1] - center[1]) ** 2;
      const wgt = Math.exp(-d2 / SIGMA ** 2);
      const y = lum[i];
      est[0] += (samples[3 * i] / y) * wgt;
      est[1] += (samples[3 * i + 1] / y) * wgt;
      est[2] += (samples[3 * i + 2] / y) * wgt;
      if (d2 < SIGMA ** 2) support++;
    });
    if (est[1] > 0) estimate = est;
    support /= bright.length;
  }
  const neutralShare = support;

  // A real lighting cast tints the midtones too. Check that a fair share of
  // mid-brightness pixels sit near the same colour; a cream subject or pink
  // petals only occupy the highlights.
  const mid = cand.slice(Math.floor(cand.length * 0.3), Math.floor(cand.length * 0.7));
  let midAgree = 0;
  for (const i of mid) {
    const [pa, pb] = normalizedAB([samples[3 * i], samples[3 * i + 1], samples[3 * i + 2]]);
    if ((pa - center[0]) ** 2 + (pb - center[1]) ** 2 < (2 * SIGMA) ** 2) midAgree++;
  }
  const midSupport = mid.length ? midAgree / mid.length : 0;

  const ey = luminanceLinear(...estimate) || 1;
  const [estL, castA, castB] = linearToOklab(...estimate.map((v) => v / ey));
  const castChroma = Math.hypot(castA, castB);
  // Confidence grows with how many bright pixels agree on the light's colour
  // and whether the midtones agree too. Large areas clipped to neutral white
  // mean the camera rendered the brightest surfaces white: a real cast would
  // leave at least one channel unclipped.
  const clippedWhiteShare = clippedWhite / n;
  const confidence =
    smoothstep(0.1, 0.35, support) *
    smoothstep(0.04, 0.2, midSupport) *
    (1 - smoothstep(0.003, 0.03, clippedWhiteShare));
  // Strong casts are probably the mood of the scene (sunsets, candlelight), so
  // correction fades out for them; tiny ones aren't worth touching.
  const wbStrength =
    castChroma < 0.006 ? 0 : 0.55 * confidence * (1 - smoothstep(0.04, 0.12, castChroma));

  // Natural light varies mostly along the warm–cool (daylight) axis; green or
  // magenta "casts" are more often the subject's own colour, so correct those less.
  const along = castA * DAYLIGHT_AXIS[0] + castB * DAYLIGHT_AXIS[1];
  const offA = castA - along * DAYLIGHT_AXIS[0];
  const offB = castB - along * DAYLIGHT_AXIS[1];
  const corrA = wbStrength * (along * DAYLIGHT_AXIS[0] + OFF_AXIS_FACTOR * offA);
  const corrB = wbStrength * (along * DAYLIGHT_AXIS[1] + OFF_AXIS_FACTOR * offB);
  const target = oklabToLinear(estL, castA - corrA, castB - corrB).map((v) => Math.max(1e-4, v));
  const wbMatrix = wbStrength > 0 ? adaptationMatrix(estimate, target) : IDENTITY;
  const applied = { a: corrA, b: corrB, chroma: Math.hypot(corrA, corrB) };
  const wb = whiteBalanceFrom
    ? {
        wbMatrix: whiteBalanceFrom.wbMatrix,
        wbStrength: whiteBalanceFrom.wbStrength,
        cast: whiteBalanceFrom.cast,
        applied: whiteBalanceFrom.applied,
        midSupport: whiteBalanceFrom.midSupport,
        illuminant: whiteBalanceFrom.illuminant,
        neutralShare: whiteBalanceFrom.neutralShare,
      }
    : {
        wbMatrix,
        wbStrength,
        cast: { a: castA, b: castB, chroma: castChroma },
        applied,
        midSupport,
        illuminant: estimate.map((v) => v / ey),
        neutralShare,
      };

  // Exposure, measured after white balance. Photos whose median sits in a
  // normal range are left alone (high-key and low-key are usually intended);
  // outside it we move halfway back towards the range, never more than 0.4 EV,
  // and never brighten highlights into clipping.
  const corrLum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    corrLum[i] = luminanceLinear(...matVec(wb.wbMatrix, [samples[3 * i], samples[3 * i + 1], samples[3 * i + 2]]));
  }
  corrLum.sort();
  const median = pct(corrLum, 0.5);
  const p995 = pct(corrLum, 0.995);
  let ev = 0;
  if (median > 1e-4) {
    if (median < MEDIAN_RANGE[0]) ev = Math.log2(MEDIAN_RANGE[0] / median) * 0.5;
    else if (median > MEDIAN_RANGE[1]) ev = Math.log2(MEDIAN_RANGE[1] / median) * 0.5;
    ev = Math.max(-0.4, Math.min(0.4, ev));
    if (ev > 0) ev = Math.min(ev, Math.max(0, Math.log2(0.98 / Math.max(p995, 1e-4))));
    if (Math.abs(ev) < 0.08) ev = 0;
  }

  return { ...wb, exposureEV: ev };
}

/**
 * The measured corrections with only the chosen parts enabled, or null if none.
 * Film looks default to white balance off: film is balanced for one light, so
 * shade goes blue and tungsten goes amber, and that imperfection is a large
 * part of what makes a photo read as analog.
 */
export function selectCorrections(an, { whiteBalance = true, exposure = true } = {}) {
  if (!an || (!whiteBalance && !exposure)) return null;
  return {
    ...an,
    ...(whiteBalance ? {} : { wbMatrix: IDENTITY, wbStrength: 0, applied: { a: 0, b: 0, chroma: 0 } }),
    ...(exposure ? {} : { exposureEV: 0 }),
  };
}

/** Short human-readable summary of what the enabled corrections change. */
export function describeAnalysis(an) {
  const parts = [];
  if (an.wbStrength > 0 && an.applied.chroma > 0.004) {
    const { a, b } = an.applied;
    const warmCool = Math.abs(b) >= Math.abs(a);
    const dir = warmCool ? (b > 0 ? 'warm' : 'cool') : a > 0 ? 'magenta' : 'green';
    parts.push(`reduced ${dir} cast`);
  }
  if (an.exposureEV !== 0) parts.push(`${an.exposureEV > 0 ? '+' : ''}${an.exposureEV.toFixed(1)} EV`);
  return parts.join(', ');
}

function applyAuto(an, rgb) {
  const c = matVec(an.wbMatrix, rgb);
  // Leave near-white highlights alone so clipped whites stay clean white.
  const keep = smoothstep(0.8, 1.0, Math.min(rgb[0], rgb[1], rgb[2]));
  const gain = 2 ** an.exposureEV;
  return c.map((v, k) => (v + (rgb[k] - v) * keep) * gain);
}

// ---------- Film look ----------

function applyLookLinear(look, curve, rgb) {
  let [r, g, b] = rgb.map((v) => Math.max(0, v));

  if (look.mono) {
    const y = look.mono.r * r + look.mono.g * g + look.mono.b * b;
    const v = sampleCurve(curve, linearToSrgb(y));
    return [v, v, v];
  }

  // Stock white balance (normalised so it doesn't change luminance).
  const temp = look.wb?.temp ?? 0;
  const tint = look.wb?.tint ?? 0;
  if (temp || tint) {
    const y0 = luminanceLinear(r, g, b);
    r *= 1 + temp;
    b *= 1 - temp;
    g *= 1 - tint;
    const y1 = luminanceLinear(r, g, b);
    if (y1 > 0) {
      r *= y0 / y1;
      g *= y0 / y1;
      b *= y0 / y1;
    }
  }

  let [L, A, B] = linearToOklab(r, g, b);
  let C = Math.hypot(A, B);
  let hue = (Math.atan2(B, A) * 180) / Math.PI;

  // Per-hue work fades out towards neutral greys, which have no meaningful hue.
  const hueWeight = smoothstep(0.015, 0.07, C);
  const adj = hueAdjust(look, hue);
  hue += adj.shift * hueWeight;
  C *= 1 + (adj.sat - 1) * hueWeight;
  L += adj.light * Math.min(1, C / 0.12);

  C *= look.sat ?? 1;
  C *= 1 - (look.hlDesat ?? 0) * smoothstep(0.72, 1.0, L);
  C *= 1 - (look.shDesat ?? 0) * (1 - smoothstep(0.05, 0.35, L));
  L -= (look.density ?? 0) * C; // dye density: saturated colours print darker

  const hr = (hue * Math.PI) / 180;
  A = C * Math.cos(hr);
  B = C * Math.sin(hr);

  const shW = 1 - smoothstep(0.0, 0.55, L);
  const hlW = smoothstep(0.45, 1.0, L);
  A += (look.split?.shadows?.a ?? 0) * shW + (look.split?.highlights?.a ?? 0) * hlW;
  B += (look.split?.shadows?.b ?? 0) * shW + (look.split?.highlights?.b ?? 0) * hlW;

  const lin = oklabToLinearGamutMapped(L, A, B);
  return lin.map((v) => sampleCurve(curve, linearToSrgb(v)));
}

// ---------- 3D LUT ----------

export const LUT_SIZE = 33;

/**
 * Bakes auto-correction + look into a 3D LUT over sRGB input.
 * @param {{analysis?: object|null, look?: object|null, strength?: number}} opts
 * @returns {{size: number, data: Float32Array}} display-space RGB in [0, 1]
 */
export function buildLut({ analysis = null, look = null, strength = 1 }, size = LUT_SIZE) {
  const data = new Float32Array(size * size * size * 3);
  const curve = look ? makeCurve(look.curve) : null;
  let o = 0;
  for (let bi = 0; bi < size; bi++) {
    for (let gi = 0; gi < size; gi++) {
      for (let ri = 0; ri < size; ri++) {
        let lin = [ri, gi, bi].map((i) => srgbToLinear(i / (size - 1)));
        if (analysis) lin = applyAuto(analysis, lin);
        const base = lin.map(linearToSrgb);
        let out = base;
        if (look && strength > 0) {
          const graded = applyLookLinear(look, curve, lin);
          out = base.map((v, k) => v + (graded[k] - v) * strength);
        }
        data[o++] = out[0];
        data[o++] = out[1];
        data[o++] = out[2];
      }
    }
  }
  return { size, data };
}

/** Applies a 3D LUT to RGBA bytes in place (trilinear interpolation). */
export function applyLut(rgba, lut) {
  const { size, data } = lut;
  const i0 = new Int32Array(256);
  const fr = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    const x = (v / 255) * (size - 1);
    const i = Math.min(size - 2, Math.floor(x));
    i0[v] = i;
    fr[v] = x - i;
  }
  const sx = 3;
  const sy = size * 3;
  const sz = size * size * 3;
  for (let p = 0; p < rgba.length; p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const fx = fr[r];
    const fy = fr[g];
    const fz = fr[b];
    const base = i0[b] * sz + i0[g] * sy + i0[r] * sx;
    for (let c = 0; c < 3; c++) {
      const o = base + c;
      const c00 = data[o] + (data[o + sx] - data[o]) * fx;
      const c10 = data[o + sy] + (data[o + sy + sx] - data[o + sy]) * fx;
      const c01 = data[o + sz] + (data[o + sz + sx] - data[o + sz]) * fx;
      const c11 = data[o + sz + sy] + (data[o + sz + sy + sx] - data[o + sz + sy]) * fx;
      const c0 = c00 + (c10 - c00) * fy;
      const c1 = c01 + (c11 - c01) * fy;
      rgba[p + c] = (c0 + (c1 - c0) * fz) * 255; // Uint8ClampedArray rounds and clamps
    }
  }
  return rgba;
}

/** Linear blend of two LUTs (e.g. auto-only and full look) for a look-strength slider. */
export function blendLuts(a, b, t) {
  const data = new Float32Array(a.data.length);
  for (let i = 0; i < data.length; i++) data[i] = a.data[i] + (b.data[i] - a.data[i]) * t;
  return { size: a.size, data };
}

// ---------- Grain ----------
//
// Gaussian noise on a lattice, from an integer hash (no stored noise fields), so
// the WebGL shader in gl.js and this JS fallback produce the same kind of grain
// at any resolution. Lattice values are bilinearly interpolated and the
// variance lost to interpolation is restored, so grain strength is uniform.

/** 32-bit integer hash of a lattice point (murmur3-style finaliser). Mirrored in gl.js. */
export function hash3(x, y, s) {
  let h = (Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(s, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Two independent unit Gaussians for a lattice point (Box–Muller). */
export function latticeGauss(x, y, seed) {
  const u1 = ((hash3(x, y, seed) >>> 8) + 0.5) / 16777216;
  const u2 = (hash3(x, y, seed ^ 0x68bc21eb) >>> 8) / 16777216;
  const r = Math.sqrt(-2 * Math.log(u1));
  return [r * Math.cos(2 * Math.PI * u2), r * Math.sin(2 * Math.PI * u2)];
}

// Grain is defined relative to the frame: on a 35mm frame it reads like a
// ~3000-pixel-wide image with 1-pixel grain. Larger renders get proportionally
// bigger clumps; smaller ones average it down (lower amplitude), as a real
// downscaled scan would.
export const GRAIN_REFERENCE = 3000;
export const GRAIN_SIGMA = 0.05; // display-space standard deviation at amount 1, full scale
export const GRAIN_CHROMA = 0.25; // share of colour (dye cloud) noise for colour stocks

/** Grain parameters for a render of this size. */
export function makeGrain(w, h, seed = 1) {
  return {
    w,
    h,
    seed,
    cell: Math.max(1, Math.max(w, h) / GRAIN_REFERENCE),
    scale: Math.min(1, Math.max(w, h) / GRAIN_REFERENCE),
  };
}

/** Grain weight by display luminance: most visible in midtones, fading at the extremes. */
export function grainWeight(L) {
  return smoothstep(0, 0.08, L) * (0.3 + 0.7 * 4 * L * (1 - L));
}

/**
 * Adds film grain to RGBA bytes (w x h, matching `grain`) in place. JS fallback
 * for the shader in gl.js.
 * @param {number} amount 0–1
 * @param {boolean} mono no colour component (black-and-white stocks)
 */
export function applyGrain(rgba, grain, amount, mono = false) {
  if (amount <= 0) return rgba;
  const { w, h, cell, seed } = grain;
  const sigma = GRAIN_SIGMA * amount * grain.scale * 255;
  const chromaMix = mono ? 0 : GRAIN_CHROMA;

  // Lattice Gaussians for the current pair of grid rows, reused across the row.
  const gw = Math.ceil(w / cell) + 2;
  let rowY = -1;
  let row0 = null;
  let row1 = null;
  const latticeRow = (gy) => {
    const out = new Float32Array(gw * 2);
    for (let gx = 0; gx < gw; gx++) {
      const [a, b] = latticeGauss(gx, gy, seed);
      out[2 * gx] = a;
      out[2 * gx + 1] = b;
    }
    return out;
  };

  for (let y = 0; y < h; y++) {
    const gyf = y / cell;
    const gy = Math.floor(gyf);
    if (gy !== rowY) {
      row0 = gy === rowY + 1 && row1 ? row1 : latticeRow(gy);
      row1 = latticeRow(gy + 1);
      rowY = gy;
    }
    const fy = gyf - gy;
    const vy = (1 - fy) ** 2 + fy ** 2;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const L = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
      const wgt = grainWeight(L);
      if (wgt === 0) continue;
      const gxf = x / cell;
      const gx = Math.floor(gxf);
      const fx = gxf - gx;
      const norm = (sigma * wgt) / Math.sqrt(((1 - fx) ** 2 + fx ** 2) * vy);
      const k0 = 2 * gx;
      const k1 = k0 + 2;
      const lerp2 = (o) =>
        (row0[k0 + o] * (1 - fx) + row0[k1 + o] * fx) * (1 - fy) + (row1[k0 + o] * (1 - fx) + row1[k1 + o] * fx) * fy;
      const n = lerp2(0) * norm;
      const c = chromaMix ? lerp2(1) * norm * chromaMix : 0;
      rgba[p] += n + c;
      rgba[p + 1] += n - c * 0.5;
      rgba[p + 2] += n - c;
    }
  }
  return rgba;
}

// ---------- Manual adjustments ----------
//
// Applied on top of auto-correction and the film look, never instead of them:
// every control is relative and 0 means "leave the result as it is".
//   Before the look (they change the light the film sees):
//     exposure (EV), temperature, tint
//   After the look (they start from the look's result):
//     highlights, shadows, clarity (local, region-aware: see "Local tone" below),
//     contrast, blacks (global tone curve), saturation, vibrance

export const MANUAL_DEFAULTS = Object.freeze({
  exposure: 0, // EV, -2..2
  temperature: 0, // -100..100, + warmer
  tint: 0, // -100..100, + magenta
  contrast: 0,
  highlights: 0,
  shadows: 0,
  blacks: 0,
  clarity: 0,
  saturation: 0,
  vibrance: 0,
});

export function isManualIdentity(m) {
  return Object.keys(MANUAL_DEFAULTS).every((k) => (m[k] ?? 0) === 0);
}

/** Pre-look: per-channel linear gains (exposure × white balance) and highlight roll-off amount. */
export function manualPre(m) {
  const t = (m.temperature ?? 0) / 100;
  const tint = (m.tint ?? 0) / 100;
  let gains = [1 + 0.4 * t, 1 - 0.3 * tint, 1 - 0.4 * t];
  // Keep luminance constant so temperature/tint don't also change brightness.
  const y = luminanceLinear(...gains);
  const ev = m.exposure ?? 0;
  gains = gains.map((g) => (g / y) * 2 ** ev);
  // Brightening pushes highlights past white: roll them off like a film shoulder
  // instead of clipping. Faded in with exposure, so 0 EV is an exact no-op.
  const rolloff = smoothstep(0, 0.5, Math.max(0, ev));
  return { gains, rolloff };
}

const SHOULDER_KNEE = 0.75;

/** Soft shoulder for linear values above the knee; `amount` 0 = plain clamp. */
export function shoulder(v, amount) {
  const clipped = Math.min(1, Math.max(0, v));
  if (amount <= 0 || v <= SHOULDER_KNEE) return clipped;
  const k = SHOULDER_KNEE;
  const soft = k + (1 - k) * (1 - Math.exp(-(v - k) / (1 - k)));
  return clipped + (soft - clipped) * amount;
}

export const MANUAL_CURVE_SIZE = 1024;

/**
 * Post-look global tone curve (display space) for contrast and blacks.
 * Highlights and shadows are local (see localToneBase), not part of this curve.
 */
export function manualToneCurve(m) {
  const c = (m.contrast ?? 0) / 100;
  const bl = (m.blacks ?? 0) / 100;
  const a = 2 ** (c * 0.9); // contrast exponent: > 1 steeper midtones, < 1 flatter
  const table = new Float32Array(MANUAL_CURVE_SIZE);
  let prev = 0;
  for (let i = 0; i < MANUAL_CURVE_SIZE; i++) {
    const x = i / (MANUAL_CURVE_SIZE - 1);
    // Symmetric S-curve around mid-grey with fixed end points.
    let y = x < 0.5 ? 0.5 * (2 * x) ** a : 1 - 0.5 * (2 * (1 - x)) ** a;
    // Blacks: lift or crush the darkest tones, fading out by mid-grey.
    y += bl * 0.08 * (1 - smoothstep(0, 0.5, y));
    y = Math.min(1, Math.max(0, y));
    if (i > 0 && y < prev) y = prev; // keep tone order
    table[i] = prev = y;
  }
  return table;
}

/** Post-look colour: OKLab chroma scale for saturation and vibrance (hue preserved). */
export function chromaScale(m, C) {
  const sat = 1 + (m.saturation ?? 0) / 100;
  // Vibrance acts mostly on muted colours, leaving already-saturated ones alone.
  const vib = 1 + ((m.vibrance ?? 0) / 100) * (1 - smoothstep(0.02, 0.18, C));
  return Math.max(0, sat * vib);
}

/** Pre-look stage for one display-space colour (CPU path). Returns display-space RGB in [0, 1]. */
export function manualPrePixel(pre, rgb) {
  return rgb.map((v, k) => linearToSrgb(shoulder(srgbToLinear(v) * pre.gains[k], pre.rolloff)));
}

/** Post-look stage for one display-space colour (CPU path). */
export function manualPostPixel(m, curve, rgb) {
  const toned = rgb.map((v) => {
    const x = Math.min(1, Math.max(0, v)) * (curve.length - 1);
    const i = Math.min(curve.length - 2, Math.floor(x));
    return curve[i] + (curve[i + 1] - curve[i]) * (x - i);
  });
  if ((m.saturation ?? 0) === 0 && (m.vibrance ?? 0) === 0) return toned;
  const [L, a, b] = linearToOklab(...toned.map(srgbToLinear));
  const k = chromaScale(m, Math.hypot(a, b));
  return oklabToLinear(L, a * k, b * k).map((v) => linearToSrgb(Math.min(1, Math.max(0, v))));
}

// ---------- Local tone (Lightroom-style highlights / shadows) ----------
//
// Highlights and shadows act on regions, not on pixel values: a dark coat is
// lifted as a whole, keeping the texture of its folds, and a bright sky is
// pulled down without flattening the clouds.
//
// 1. Base layer: an edge-preserving smoothing of log2 luminance (self-guided
//    filter). It follows object edges but ignores fine texture. Only the
//    filter's linear coefficients (A, B) are stored, at reduced resolution;
//    at full resolution base = A * logY + B, which snaps back to the photo's
//    own edges (the "fast guided filter" upsampling).
// 2. Each pixel gets an exposure change (in stops) chosen from its region's
//    base brightness. Every pixel in a region moves by the same amount, so local
//    contrast and colour are preserved, and the edge-aware base stops the change
//    from bleeding across edges (no halos).

export const LOCAL_TONE_MAX = 768; // base layer resolution (long side)
export const LOCAL_TONE_STOPS = 1.5; // exposure change at ±100 in the middle of each range
export const CLARITY_GAIN = 0.7; // detail multiplier change at ±100
export const CLARITY_DETAIL_LIMIT = 1.5; // stops; caps the boost on strong local differences
const LOG_FLOOR = 1 / 1024; // keeps log2 finite in pure black

function logLuminance(r, g, b) {
  return Math.log2(luminanceLinear(r, g, b) + LOG_FLOOR);
}

/**
 * Edge-aware base layer coefficients from display-space RGBA (already graded up
 * to the point where highlights/shadows apply).
 * @returns {{w: number, h: number, A: Float32Array, B: Float32Array}}
 */
export function localToneBase(rgba, w, h) {
  const n = w * h;
  const I = new Float32Array(n);
  const II = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    I[i] = logLuminance(srgbToLinear(rgba[p] / 255), srgbToLinear(rgba[p + 1] / 255), srgbToLinear(rgba[p + 2] / 255));
    II[i] = I[i] * I[i];
  }
  // Region size ~4% of the frame; eps in stops²: brightness steps much larger
  // than ~0.4 stop count as edges, smaller variation as texture.
  const r = Math.max(2, Math.round(Math.max(w, h) * 0.04));
  const eps = 0.15;
  const mI = boxMean(I, w, h, r);
  const mII = boxMean(II, w, h, r);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, mII[i] - mI[i] * mI[i]);
    a[i] = v / (v + eps);
    b[i] = mI[i] * (1 - a[i]);
  }
  return { w, h, A: boxMean(a, w, h, r), B: boxMean(b, w, h, r) };
}

/** Tone-range weights from a region's base brightness (log2 luminance). */
export function localToneWeights(base) {
  const t = Math.min(1, Math.max(0, (base + 10) / 10)); // 2^-10 … 1
  return {
    shadows: smoothstep(0, 0.25, t) * (1 - smoothstep(0.5, 0.8, t)),
    // Bright regions with detail; fades out for regions at pure white, which
    // have nothing to recover and would only turn grey.
    highlights: smoothstep(0.7, 0.93, t) * (1 - smoothstep(0.975, 1, t)),
    // Clarity works on the midtones, sparing deep shadows (noise) and bright highlights.
    midtones: smoothstep(0.25, 0.55, t) * (1 - smoothstep(0.85, 0.98, t)),
  };
}

/**
 * Exposure change in stops for a pixel (log2 luminance `own`) in a region with
 * this base brightness. A pixel that is itself pure white is never pulled down,
 * even where the region average dips near an edge (prevents grey fringes).
 */
export function localToneStops(base, own, shadows, highlights, clarity = 0) {
  const w = localToneWeights(base);
  const ownT = Math.min(1, Math.max(0, (own + 10) / 10));
  const protectWhite = 1 - smoothstep(0.975, 1, ownT);
  let stops = LOCAL_TONE_STOPS * ((shadows / 100) * w.shadows + (highlights / 100) * w.highlights * protectWhite);
  if (clarity) {
    // Clarity scales detail (how far the pixel sits from its region's average)
    // in the midtones: up to 1.7x at +100, 0.3x at -100. The region average
    // itself doesn't move, so overall brightness and colour stay put.
    const detail = Math.max(-CLARITY_DETAIL_LIMIT, Math.min(CLARITY_DETAIL_LIMIT, own - base));
    stops += (clarity / 100) * CLARITY_GAIN * detail * w.midtones * protectWhite;
  }
  return stops;
}

/** Bilinear sample of the base-layer coefficients at normalised (u, v), texel centres. */
export function sampleLocalBase(local, u, v) {
  const x = Math.min(local.w - 1, Math.max(0, u * local.w - 0.5));
  const y = Math.min(local.h - 1, Math.max(0, v * local.h - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(local.w - 1, x0 + 1);
  const y1 = Math.min(local.h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const at = (arr) =>
    (arr[y0 * local.w + x0] * (1 - fx) + arr[y0 * local.w + x1] * fx) * (1 - fy) +
    (arr[y1 * local.w + x0] * (1 - fx) + arr[y1 * local.w + x1] * fx) * fy;
  return [at(local.A), at(local.B)];
}

/** Local highlights/shadows for one display-space colour at normalised (u, v). */
export function localTonePixel(local, u, v, rgb, shadows, highlights, clarity = 0) {
  const lin = rgb.map(srgbToLinear);
  const [A, B] = sampleLocalBase(local, u, v);
  const own = logLuminance(...lin);
  const gain = 2 ** localToneStops(A * own + B, own, shadows, highlights, clarity);
  return lin.map((c) => linearToSrgb(c * gain));
}

/** The manual settings that apply before highlights/shadows (to build the base layer from). */
export function manualBeforeLocal(m) {
  return { ...m, highlights: 0, shadows: 0, clarity: 0, contrast: 0, blacks: 0, saturation: 0, vibrance: 0 };
}

export function hasLocalTone(m) {
  return !!m && ((m.highlights ?? 0) !== 0 || (m.shadows ?? 0) !== 0 || (m.clarity ?? 0) !== 0);
}

/**
 * CPU fallback for the whole colour stage: manual pre → LUT (float trilinear) →
 * manual post, in one pass over RGBA bytes, in place.
 */
export function gradePixels(rgba, lut, manual, local = null, width = 0) {
  if (!manual || isManualIdentity(manual)) return applyLut(rgba, lut);
  const useLocal = local && width > 0 && hasLocalTone(manual);
  const height = useLocal ? rgba.length / 4 / width : 0;
  const pre = manualPre(manual);
  const curve = manualToneCurve(manual);
  const preTable = [0, 1, 2].map((k) => {
    // 8-bit input → pre-look value per channel, precomputed (256 entries each).
    const t = new Float32Array(256);
    for (let v = 0; v < 256; v++) t[v] = linearToSrgb(shoulder(srgbToLinear(v / 255) * pre.gains[k], pre.rolloff));
    return t;
  });
  const out = [0, 0, 0];
  for (let p = 0; p < rgba.length; p += 4) {
    const rgb = [preTable[0][rgba[p]], preTable[1][rgba[p + 1]], preTable[2][rgba[p + 2]]];
    sampleLut(lut, rgb, out);
    let graded = out;
    if (useLocal) {
      const i = p / 4;
      const u = ((i % width) + 0.5) / width;
      const v = (Math.floor(i / width) + 0.5) / height;
      graded = localTonePixel(local, u, v, out, manual.shadows, manual.highlights, manual.clarity ?? 0);
    }
    const post = manualPostPixel(manual, curve, graded);
    rgba[p] = post[0] * 255;
    rgba[p + 1] = post[1] * 255;
    rgba[p + 2] = post[2] * 255;
  }
  return rgba;
}

/** Trilinear LUT lookup for a float RGB in [0, 1]. */
export function sampleLut(lut, [r, g, b], out = [0, 0, 0]) {
  const { size, data } = lut;
  const pos = (v) => {
    const x = Math.min(1, Math.max(0, v)) * (size - 1);
    const i = Math.min(size - 2, Math.floor(x));
    return [i, x - i];
  };
  const [ri, fx] = pos(r);
  const [gi, fy] = pos(g);
  const [bi, fz] = pos(b);
  const sx = 3;
  const sy = size * 3;
  const sz = size * size * 3;
  const base = bi * sz + gi * sy + ri * sx;
  for (let c = 0; c < 3; c++) {
    const o = base + c;
    const c00 = data[o] + (data[o + sx] - data[o]) * fx;
    const c10 = data[o + sy] + (data[o + sy + sx] - data[o + sy]) * fx;
    const c01 = data[o + sz] + (data[o + sz + sx] - data[o + sz]) * fx;
    const c11 = data[o + sz + sy] + (data[o + sz + sy + sx] - data[o + sz + sy]) * fx;
    const c0 = c00 + (c10 - c00) * fy;
    const c1 = c01 + (c11 - c01) * fy;
    out[c] = c0 + (c1 - c0) * fz;
  }
  return out;
}
