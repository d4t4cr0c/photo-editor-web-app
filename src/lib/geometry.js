// Crop, rotate, straighten and flip. Pure math (no DOM) so it can be unit tested.
//
// Geometry is non-destructive: blur, masks and colour all work on the photo in
// its original orientation, and this transform is applied last, for display and
// export. In order, a source pixel is
//   1. turned by `quarter` × 90° clockwise,
//   2. mirrored (`flipH`, `flipV`) — after the turn, so they always flip what you see,
//   3. straightened: rotated by `angle` degrees (clockwise) about the centre,
//   4. cropped to `crop`, a rectangle normalised to the turned photo (the
//      "frame"): x, y, w, h in [0, 1].
// The crop always stays inside the straightened photo, so no empty corners
// ever show.

export const ANGLE_MAX = 45;

export const IDENTITY = Object.freeze({
  quarter: 0,
  flipH: false,
  flipV: false,
  angle: 0,
  crop: Object.freeze({ x: 0, y: 0, w: 1, h: 1 }),
});

const FULL = { x: 0, y: 0, w: 1, h: 1 };
const EPS = 1e-9;

export function isIdentity(g) {
  const c = g.crop;
  return g.quarter === 0 && !g.flipH && !g.flipV && g.angle === 0 && c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1;
}

/** Size of the turned photo (the frame the crop is measured in), in source pixels. */
export function frameSize(g, sw, sh) {
  return g.quarter % 2 ? [sh, sw] : [sw, sh];
}

/** Size of the cropped result in source pixels (rounded, at least 1). */
export function outputSize(g, sw, sh) {
  const [fw, fh] = frameSize(g, sw, sh);
  return [Math.max(1, Math.round(g.crop.w * fw)), Math.max(1, Math.round(g.crop.h * fh))];
}

// ---------- Affine matrices: [a, b, c, d, e, f] maps (x, y) to (a x + c y + e, b x + d y + f), like canvas setTransform ----------

export function multiply(m, n) {
  // m ∘ n: apply n first, then m.
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

const translate = (x, y) => [1, 0, 0, 1, x, y];
const scale = (x, y = x) => [x, 0, 0, y, 0, 0];
function rotate(rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
}

/**
 * Matrix from source pixels to output pixels: the crop's top-left is (0, 0)
 * and one unit is one source pixel. With `{ crop: false }` the output is the
 * whole frame instead (what the crop tool shows).
 */
export function geometryMatrix(g, sw, sh, { crop = true } = {}) {
  const [fw, fh] = frameSize(g, sw, sh);
  // Exact quarter turns: no floating point noise for 90°/180°/270°.
  const q = [
    [1, 0, 0, 1],
    [0, 1, -1, 0],
    [-1, 0, 0, -1],
    [0, -1, 1, 0],
  ][((g.quarter % 4) + 4) % 4];
  let m = translate(-sw / 2, -sh / 2);
  m = multiply([...q, 0, 0], m);
  m = multiply(scale(g.flipH ? -1 : 1, g.flipV ? -1 : 1), m);
  if (g.angle) m = multiply(rotate((g.angle * Math.PI) / 180), m);
  m = multiply(translate(fw / 2, fh / 2), m);
  if (crop) m = multiply(translate(-g.crop.x * fw, -g.crop.y * fh), m);
  return m;
}

// ---------- Fitting the crop inside the straightened photo ----------

/** Whether a crop rectangle (normalised to the frame) lies inside the frame and the straightened photo. */
export function cropFits(crop, g, sw, sh, tolerance = 1e-6) {
  const [fw, fh] = frameSize(g, sw, sh);
  const t = tolerance;
  if (crop.w <= 0 || crop.h <= 0) return false;
  if (crop.x < -t || crop.y < -t || crop.x + crop.w > 1 + t || crop.y + crop.h > 1 + t) return false;
  if (!g.angle) return true;
  const rad = (-g.angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const tx = t * fw + 1e-6;
  const ty = t * fh + 1e-6;
  for (const [nx, ny] of [
    [crop.x, crop.y],
    [crop.x + crop.w, crop.y],
    [crop.x, crop.y + crop.h],
    [crop.x + crop.w, crop.y + crop.h],
  ]) {
    // Corner relative to the centre, turned back by the straighten angle.
    const px = (nx - 0.5) * fw;
    const py = (ny - 0.5) * fh;
    const qx = px * c - py * s;
    const qy = px * s + py * c;
    if (Math.abs(qx) > fw / 2 + tx || Math.abs(qy) > fh / 2 + ty) return false;
  }
  return true;
}

/** Pixel aspect ratio (width / height) of a crop. */
export function cropAspect(crop, g, sw, sh) {
  const [fw, fh] = frameSize(g, sw, sh);
  return (crop.w * fw) / (crop.h * fh);
}

/**
 * Largest crop with pixel aspect `aspect` (or the frame's own when null),
 * centred, that fits inside the straightened photo.
 */
export function maxCrop(aspect, g, sw, sh) {
  const [fw, fh] = frameSize(g, sw, sh);
  const r = aspect ?? fw / fh;
  const rad = (Math.abs(g.angle) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // Half height b of a centred r:1 rectangle whose corners stay inside the
  // rotated fw × fh photo and inside the frame.
  const b = Math.min(fw / 2 / (r * c + s), fh / 2 / (r * s + c), fw / 2 / r, fh / 2);
  const w = (2 * b * r) / fw;
  const h = (2 * b) / fh;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/** Largest t in [0, 1] for which ok(t) holds, given ok(0) holds (bisection). */
function bisect(ok, steps = 24) {
  if (ok(1)) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < steps; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

const lerpRect = (a, b, t) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  w: a.w + (b.w - a.w) * t,
  h: a.h + (b.h - a.h) * t,
});

/**
 * Moves the largest centred crop of `aspect` as close to `center` (normalised)
 * as it fits: used when the aspect ratio changes, so the crop stays where it was.
 */
export function cropAround(center, aspect, g, sw, sh) {
  const base = maxCrop(aspect, g, sw, sh);
  const target = { ...base, x: center[0] - base.w / 2, y: center[1] - base.h / 2 };
  const t = bisect((t) => cropFits(lerpRect(base, target, t), g, sw, sh));
  return lerpRect(base, target, t);
}

/**
 * `crop` if it fits, otherwise the same rectangle shrunk about its centre
 * until it does (or the centred maximum when even its centre is outside).
 */
export function fitCrop(crop, g, sw, sh) {
  if (cropFits(crop, g, sw, sh)) return { ...crop };
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  const at = (k) => ({ x: cx - (crop.w * k) / 2, y: cy - (crop.h * k) / 2, w: crop.w * k, h: crop.h * k });
  const smallest = 1e-4;
  if (!cropFits(at(smallest), g, sw, sh)) return cropAround([cx, cy], cropAspect(crop, g, sw, sh), g, sw, sh);
  // Largest scale factor k in [smallest, 1] that fits.
  return at(smallest + (1 - smallest) * bisect((t) => cropFits(at(smallest + (1 - smallest) * t), g, sw, sh)));
}

// ---------- Edits (each returns a new geometry) ----------

/** Turns the result a quarter turn: dir 1 = clockwise, -1 = counter-clockwise. */
export function rotateQuarter(g, dir) {
  const c = g.crop;
  // The crop turns with the photo.
  const crop = dir > 0 ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w };
  // Turning after a mirror is the same as mirroring the other axis after the turn.
  return {
    quarter: (((g.quarter + dir) % 4) + 4) % 4,
    flipH: g.flipV,
    flipV: g.flipH,
    angle: g.angle,
    crop,
  };
}

/** Mirrors the result as you see it: 'h' left to right, 'v' top to bottom. */
export function flip(g, axis) {
  const c = g.crop;
  if (axis === 'h') return { ...g, flipH: !g.flipH, angle: -g.angle + 0, crop: { ...c, x: 1 - c.x - c.w } };
  return { ...g, flipV: !g.flipV, angle: -g.angle + 0, crop: { ...c, y: 1 - c.y - c.h } };
}

/**
 * Sets the straighten angle. The crop starts from `base` (the crop before the
 * slider started moving, so dragging back to 0 brings it back) and shrinks to fit.
 * An uncropped photo stays at the largest crop of its own aspect ratio.
 */
export function setAngle(g, angle, sw, sh, base = g.crop) {
  const a = Math.max(-ANGLE_MAX, Math.min(ANGLE_MAX, angle)) + 0;
  const next = { ...g, angle: a };
  const full = Math.abs(base.x) < EPS && Math.abs(base.y) < EPS && Math.abs(base.w - 1) < EPS && Math.abs(base.h - 1) < EPS;
  next.crop = full ? maxCrop(null, next, sw, sh) : fitCrop(base, next, sw, sh);
  if (a === 0 && full) next.crop = { ...FULL };
  return next;
}

/** Smallest crop side, in source pixels of the frame. */
export function minCropSize(g, sw, sh) {
  const [fw, fh] = frameSize(g, sw, sh);
  return Math.max(16, 0.03 * Math.max(fw, fh));
}

/**
 * Crop while dragging a handle ('n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw') or
 * the whole rectangle ('move'), by (dx, dy) normalised to the frame from the
 * drag start. `aspect` (pixel width / height) locks the shape; null is free.
 * The result always fits: the drag stops at the edge of the photo.
 */
export function dragCrop(start, handle, dx, dy, aspect, g, sw, sh) {
  const [fw, fh] = frameSize(g, sw, sh);
  if (handle === 'move') {
    const moved = (tx, ty) => ({ ...start, x: start.x + tx, y: start.y + ty });
    // Slide along an edge instead of stopping dead: x first, then y.
    const kx = bisect((t) => cropFits(moved(dx * t, 0), g, sw, sh));
    const ky = bisect((t) => cropFits(moved(dx * kx, dy * t), g, sw, sh));
    return moved(dx * kx, dy * ky);
  }

  const minW = minCropSize(g, sw, sh) / fw;
  const minH = minCropSize(g, sw, sh) / fh;
  const hasN = handle.includes('n');
  const hasS = handle.includes('s');
  const hasW = handle.includes('w');
  const hasE = handle.includes('e');
  // Edges in normalised frame coordinates.
  let left = start.x;
  let right = start.x + start.w;
  let top = start.y;
  let bottom = start.y + start.h;
  if (hasW) left = Math.min(left + dx, right - minW);
  if (hasE) right = Math.max(right + dx, left + minW);
  if (hasN) top = Math.min(top + dy, bottom - minH);
  if (hasS) bottom = Math.max(bottom + dy, top + minH);

  let next;
  if (aspect) {
    const r = (aspect * fh) / fw; // aspect in normalised units: w / h
    let w = right - left;
    let h = bottom - top;
    if ((hasW || hasE) && (hasN || hasS)) {
      // Corner: follow whichever side moved further, the other keeps the ratio.
      if (w / r >= h) h = w / r;
      else w = h * r;
    } else if (hasW || hasE) {
      h = w / r;
    } else {
      w = h * r;
    }
    if (w < minW) (w = minW), (h = w / r);
    if (h < minH) (h = minH), (w = h * r);
    // Anchor the opposite side (or the centre, for the axis not being dragged).
    const x = hasW ? start.x + start.w - w : hasE ? start.x : start.x + (start.w - w) / 2;
    const y = hasN ? start.y + start.h - h : hasS ? start.y : start.y + (start.h - h) / 2;
    next = { x, y, w, h };
  } else {
    next = { x: left, y: top, w: right - left, h: bottom - top };
  }
  if (cropFits(next, g, sw, sh)) return next;
  return lerpRect(start, next, bisect((t) => cropFits(lerpRect(start, next, t), g, sw, sh)));
}

/**
 * The crop moved to whole source pixels (inward, so it still fits): exports
 * are then pixel-exact, with no half-pixel softening at the edges.
 */
export function snapCrop(g, sw, sh) {
  const [fw, fh] = frameSize(g, sw, sh);
  const c = g.crop;
  const x0 = Math.max(0, Math.ceil(c.x * fw - 1e-6));
  const y0 = Math.max(0, Math.ceil(c.y * fh - 1e-6));
  const x1 = Math.min(fw, Math.max(x0 + 1, Math.floor((c.x + c.w) * fw + 1e-6)));
  const y1 = Math.min(fh, Math.max(y0 + 1, Math.floor((c.y + c.h) * fh + 1e-6)));
  return { ...g, crop: { x: x0 / fw, y: y0 / fh, w: (x1 - x0) / fw, h: (y1 - y0) / fh } };
}

/**
 * The same crop, expressed without quarter turns or flips: it covers exactly
 * the same part of the photo, in the photo's own orientation. Used to measure
 * the cropped area (rotating or flipping doesn't change which pixels it holds).
 */
export function sourceRegion(g) {
  let r = g;
  while (r.quarter !== 0) r = rotateQuarter(r, -1);
  if (r.flipH) r = flip(r, 'h');
  if (r.flipV) r = flip(r, 'v');
  return r;
}
