import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boxMean,
  guidedFilter,
  shapeMask,
  combineMasks,
  compositeBlur,
  stampBrush,
  strokeSegment,
  applyPaint,
  hasPaint,
  PAINT_MAX,
  clearPaintUnder,
} from '../src/lib/mask.js';

function naiveBoxMean(src, w, h, r) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let count = 0;
      for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) {
        for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
          sum += src[yy * w + xx];
          count++;
        }
      }
      out[y * w + x] = sum / count;
    }
  }
  return out;
}

test('boxMean matches a brute-force mean, including borders and large radii', () => {
  const w = 13;
  const h = 7;
  const src = Float32Array.from({ length: w * h }, (_, i) => (i * 37) % 11);
  for (const r of [0, 1, 3, 20]) {
    const fast = boxMean(src, w, h, r);
    const slow = naiveBoxMean(src, w, h, r);
    for (let i = 0; i < src.length; i++) assert.ok(Math.abs(fast[i] - slow[i]) < 1e-4, `r=${r} i=${i}`);
  }
});

test('guidedFilter snaps a blurry mask to a sharp edge in the guide', () => {
  const w = 40;
  const h = 10;
  const guide = new Float32Array(w * h);
  const blurry = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      guide[y * w + x] = x < 20 ? 0.9 : 0.1; // hard edge at x = 20
      blurry[y * w + x] = Math.min(1, Math.max(0, (26 - x) / 12)); // soft ramp centred near the edge
    }
  }
  const q = guidedFilter(guide, blurry, w, h, 4, 1e-4);
  const row = 5 * w;
  // Away from the edge the result is flat on each side, with a big jump at the edge.
  assert.ok(q[row + 18] - q[row + 21] > 0.4, `jump ${q[row + 18]} -> ${q[row + 21]}`);
  assert.ok(Math.abs(q[row + 18] - q[row + 16]) < 0.1);
  for (const v of q) assert.ok(v >= 0 && v <= 1);
});

test('shapeMask keeps the 0.5 boundary and pushes values towards 0/1', () => {
  const mask = Float32Array.from([0, 0.3, 0.5, 0.7, 1]);
  const crisp = shapeMask(mask, 5, 1, 0);
  assert.equal(crisp[0], 0);
  assert.equal(crisp[4], 1);
  assert.ok(Math.abs(crisp[2] - 0.5) < 1e-6);
  assert.ok(crisp[1] < 0.05 && crisp[3] > 0.95);
});

test('combineMasks replace / add / subtract', () => {
  const a = Float32Array.from([0, 1, 0.5]);
  const b = Float32Array.from([1, 0, 0.8]);
  assert.deepEqual([...combineMasks(a, b, 'replace')], [...b]);
  assert.deepEqual([...combineMasks(null, b, 'add')], [...b]);
  assert.deepEqual([...combineMasks(a, b, 'add')].map((v) => +v.toFixed(3)), [1, 1, 0.8]);
  assert.deepEqual([...combineMasks(a, b, 'subtract')].map((v) => +v.toFixed(3)), [0, 1, 0.2]);
});

test('compositeBlur keeps the subject sharp and uses background-only colour elsewhere', () => {
  const sharp = Uint8ClampedArray.from([200, 0, 0, 255, 0, 0, 200, 255, 0, 0, 200, 255]);
  const bgBlur = Uint8ClampedArray.from([0, 0, 0, 0, 10, 20, 30, 255, 10, 20, 30, 32]);
  const fullBlur = Uint8ClampedArray.from([50, 50, 50, 255, 60, 60, 60, 255, 90, 90, 90, 255]);
  const matte = Uint8ClampedArray.from([255, 0, 0]);
  const out = new Uint8ClampedArray(12);
  compositeBlur(sharp, bgBlur, fullBlur, matte, out);
  assert.deepEqual([...out.slice(0, 4)], [200, 0, 0, 255]); // subject untouched
  assert.deepEqual([...out.slice(4, 8)], [10, 20, 30, 255]); // trusted background blur
  assert.deepEqual([...out.slice(8, 12)], [50, 55, 60, 255]); // half-trusted: mix with full blur
});

test('stampBrush paints a solid core with a soft edge, and erase overrides add', () => {
  const w = 21;
  const h = 21;
  const paint = new Int8Array(w * h);
  stampBrush(paint, w, h, 10.5, 10.5, 8, false);
  assert.equal(paint[10 * w + 10], PAINT_MAX); // centre
  assert.equal(paint[10 * w + 0], 0); // outside the radius
  const edge = paint[10 * w + 17]; // ~6.5 px out, inside the fade
  assert.ok(edge > 0 && edge < PAINT_MAX, `edge ${edge}`);

  stampBrush(paint, w, h, 10.5, 10.5, 3, true);
  assert.equal(paint[10 * w + 10], -PAINT_MAX);
  assert.equal(paint[10 * w + 14], PAINT_MAX); // 4 px out: solid core, beyond the small eraser
});

test('strokeSegment leaves no gaps along a fast stroke', () => {
  const w = 100;
  const h = 10;
  const paint = new Int8Array(w * h);
  strokeSegment(paint, w, h, 5, 5, 95, 5, 3, false);
  for (let x = 5; x <= 95; x++) assert.equal(paint[5 * w + x], PAINT_MAX, `x=${x}`);
});

test('applyPaint forces subject / background over the detected mask', () => {
  const mask = Float32Array.from([0.2, 0.9, 0.5]);
  const paint = Int8Array.from([PAINT_MAX, -PAINT_MAX, 0]);
  assert.deepEqual([...applyPaint(mask, paint)].map((v) => +v.toFixed(3)), [1, 0, 0.5]);
  assert.deepEqual([...applyPaint(null, paint)], [1, 0, 0]);
  assert.equal(hasPaint(new Int8Array(4)), false);
  assert.equal(hasPaint(paint), true);
});

test('clearPaintUnder removes strokes that contradict a click on that object', () => {
  const paint = Int8Array.from([PAINT_MAX, -PAINT_MAX, PAINT_MAX, -PAINT_MAX]);
  const picked = Float32Array.from([1, 1, 0, 0]);
  assert.deepEqual([...clearPaintUnder(paint, picked, 'add')], [PAINT_MAX, 0, PAINT_MAX, -PAINT_MAX]);
  assert.deepEqual([...clearPaintUnder(paint, picked, 'subtract')], [0, -PAINT_MAX, PAINT_MAX, -PAINT_MAX]);
  assert.deepEqual([...paint], [PAINT_MAX, -PAINT_MAX, PAINT_MAX, -PAINT_MAX]); // input untouched
});
