// Pure mask and compositing math. No DOM access, so it can be unit tested in Node.

/**
 * Mean filter over a (2r+1)x(2r+1) window, clamped at the image borders
 * (each output is the mean of the pixels that actually fall inside the image).
 * Runs in O(w*h) regardless of r.
 */
export function boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  if (r <= 0) {
    out.set(src);
    return out;
  }

  // Horizontal pass.
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    const firstEnd = Math.min(r, w - 1);
    for (let x = 0; x <= firstEnd; x++) sum += src[row + x];
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r);
      const hi = Math.min(w - 1, x + r);
      tmp[row + x] = sum / (hi - lo + 1);
      const add = x + r + 1;
      const sub = x - r;
      if (add < w) sum += src[row + add];
      if (sub >= 0) sum -= src[row + sub];
    }
  }

  // Vertical pass.
  for (let x = 0; x < w; x++) {
    let sum = 0;
    const firstEnd = Math.min(r, h - 1);
    for (let y = 0; y <= firstEnd; y++) sum += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const lo = Math.max(0, y - r);
      const hi = Math.min(h - 1, y + r);
      out[y * w + x] = sum / (hi - lo + 1);
      const add = y + r + 1;
      const sub = y - r;
      if (add < h) sum += tmp[add * w + x];
      if (sub >= 0) sum -= tmp[sub * w + x];
    }
  }
  return out;
}

/**
 * Grayscale guided filter (He et al.). Smooths `p` while snapping its edges
 * to the edges of the guide image `I`. Both inputs are Float32Arrays in [0, 1].
 */
export function guidedFilter(I, p, w, h, r, eps) {
  const n = w * h;
  const Ip = new Float32Array(n);
  const II = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    Ip[i] = I[i] * p[i];
    II[i] = I[i] * I[i];
  }
  const meanI = boxMean(I, w, h, r);
  const meanP = boxMean(p, w, h, r);
  const meanIp = boxMean(Ip, w, h, r);
  const meanII = boxMean(II, w, h, r);

  const a = Ip; // reuse buffers
  const b = II;
  for (let i = 0; i < n; i++) {
    const varI = meanII[i] - meanI[i] * meanI[i];
    const covIp = meanIp[i] - meanI[i] * meanP[i];
    a[i] = covIp / (varI + eps);
    b[i] = meanP[i] - a[i] * meanI[i];
  }
  const meanA = boxMean(a, w, h, r);
  const meanB = boxMean(b, w, h, r);

  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = meanA[i] * I[i] + meanB[i];
    q[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return q;
}

/** Rec. 601 luminance in [0, 1] from RGBA bytes. */
export function luminance(rgba, w, h) {
  const n = w * h;
  const out = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[i] = (0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]) / 255;
  }
  return out;
}

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Turns a soft subject probability map into the final matte.
 * softness in [0, 1]: 0 = crisp edge, 1 = very gradual falloff.
 */
export function shapeMask(mask, w, h, softness) {
  const halfWidth = 0.04 + 0.42 * softness;
  const shaped = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    shaped[i] = smoothstep(0.5 - halfWidth, 0.5 + halfWidth, mask[i]);
  }
  const featherRadius = Math.round(softness * Math.max(w, h) * 0.006);
  return featherRadius > 0 ? boxMean(shaped, w, h, featherRadius) : shaped;
}

/** Combines two masks: 'replace' | 'add' (union) | 'subtract'. */
export function combineMasks(base, incoming, mode) {
  if (!base || mode === 'replace') return Float32Array.from(incoming);
  const out = new Float32Array(base.length);
  for (let i = 0; i < base.length; i++) {
    out[i] = mode === 'add' ? Math.max(base[i], incoming[i]) : Math.min(base[i], 1 - incoming[i]);
  }
  return out;
}

/**
 * Final per-pixel composite, written into `out` (RGBA bytes, alpha forced opaque).
 *
 * sharp     - original pixels.
 * bgBlur    - blur of the image with alpha = background mask, read back
 *             unpremultiplied, so its colour is a normalised average of
 *             background pixels only (no subject colour halo).
 * fullBlur  - blur of the whole image, used where bgBlur has too little
 *             coverage to be reliable (deep inside the subject).
 * matte     - subject alpha bytes (0..255), one per pixel.
 */
export function compositeBlur(sharp, bgBlur, fullBlur, matte, out) {
  const n = matte.length;
  const coverageFull = 64; // bgBlur alpha at which we fully trust its colour
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const m = matte[i] / 255;
    const coverage = Math.min(1, bgBlur[j + 3] / coverageFull);
    for (let c = 0; c < 3; c++) {
      const bg = coverage * bgBlur[j + c] + (1 - coverage) * fullBlur[j + c];
      out[j + c] = m * sharp[j + c] + (1 - m) * bg;
    }
    out[j + 3] = 255;
  }
  return out;
}

// ---------- Brush ----------
//
// Brush edits live in a signed Int8Array "paint" layer at work resolution:
// +127 forces subject, -127 forces background, 0 leaves the detected mask alone.
// Keeping it separate from the detected mask means refinement never undoes a
// stroke, and later clicks with Shift/⌥ keep the strokes.

export const PAINT_MAX = 127;

/** Stamps one round brush dab. Inner 60% of the radius is solid, then it fades out. */
export function stampBrush(paint, w, h, cx, cy, radius, erase) {
  const r = Math.max(0.5, radius);
  const core = r * 0.6;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= r) continue;
      const f = d <= core ? 1 : 1 - smoothstep(core, r, d);
      const v = Math.round(f * PAINT_MAX);
      const i = y * w + x;
      if (erase) {
        if (-v < paint[i]) paint[i] = -v;
      } else if (v > paint[i]) {
        paint[i] = v;
      }
    }
  }
}

/** Stamps dabs along a line so fast strokes don't leave gaps. */
export function strokeSegment(paint, w, h, x0, y0, x1, y1, radius, erase) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const step = Math.max(0.5, radius / 4);
  const n = Math.max(1, Math.ceil(dist / step));
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    stampBrush(paint, w, h, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, erase);
  }
}

/** Detected mask with brush edits applied, clamped to [0, 1]. `mask` may be null. */
export function applyPaint(mask, paint) {
  const out = new Float32Array(paint.length);
  for (let i = 0; i < paint.length; i++) {
    const v = (mask ? mask[i] : 0) + paint[i] / PAINT_MAX;
    out[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return out;
}

/** True if any brush edits exist. */
export function hasPaint(paint) {
  for (let i = 0; i < paint.length; i++) if (paint[i] !== 0) return true;
  return false;
}

/**
 * Drops brush edits that would fight a click selection: after a Shift-click
 * (add) clears erase strokes on the picked object, after an ⌥-click (subtract)
 * clears add strokes on it. Returns a new paint layer.
 */
export function clearPaintUnder(paint, picked, mode) {
  const out = Int8Array.from(paint);
  for (let i = 0; i < out.length; i++) {
    if (picked[i] < 0.5) continue;
    if (mode === 'add' && out[i] < 0) out[i] = 0;
    else if (mode === 'subtract' && out[i] > 0) out[i] = 0;
  }
  return out;
}
