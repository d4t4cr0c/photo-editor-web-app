import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resizeMap, focusDepth, circleOfConfusion, levelWeight, falloffExponent, BLUR_LEVELS, FOREGROUND_MAX } from '../src/lib/depth.js';

/**
 * Scene in disparity (larger = closer): far street at the top (0.05), the
 * subject in the middle rows (0.5), and a table at the bottom (0.9).
 */
function scene(w = 40, h = 60) {
  const depth = new Float32Array(w * h);
  const matte = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (y < 20) depth[i] = 0.05;
      else if (y < 45) {
        depth[i] = 0.5;
        if (x > 10 && x < 30) matte[i] = 1;
      } else depth[i] = 0.9;
    }
  }
  return { depth, matte, w, h };
}

test('focus is the subject’s depth; without a subject, the centre of the frame', () => {
  const { depth, matte, w, h } = scene();
  assert.ok(Math.abs(focusDepth(depth, matte, w, h) - 0.5) < 1e-6);
  assert.ok(Math.abs(focusDepth(depth, null, w, h) - 0.5) < 1e-6);
});

test('blur grows away from the focus plane in both directions, and the subject stays sharp', () => {
  const { depth, matte, w, h } = scene();
  const coc = circleOfConfusion(depth, matte, 0.5);
  const at = (x, y) => coc[y * w + x];
  assert.ok(Math.abs(at(5, 5) - 1) < 1e-6, `far background gets full blur: ${at(5, 5)}`); // behind
  assert.ok(at(5, 55) < -0.5, `table in front is blurred (negative): ${at(5, 55)}`);
  assert.equal(at(20, 30), 0); // subject (matte) is sharp
  assert.equal(at(5, 30), 0); // same plane as the subject: in focus
  // Never beyond the caps.
  for (const c of coc) assert.ok(c <= 1 && c >= -FOREGROUND_MAX);
});

test('foreground strength scales only the front blur', () => {
  const { depth, matte } = scene();
  const full = circleOfConfusion(depth, matte, 0.5, { foreground: 1 });
  const none = circleOfConfusion(depth, matte, 0.5, { foreground: 0 });
  const half = circleOfConfusion(depth, matte, 0.5, { foreground: 0.5 });
  for (let i = 0; i < full.length; i++) {
    if (full[i] >= 0) assert.equal(none[i], full[i]);
    else {
      assert.equal(none[i], 0);
      assert.ok(Math.abs(half[i] - full[i] / 2) < 1e-6);
    }
  }
});

test('near and far are scaled separately: an object just in front blurs much less than the nearest one', () => {
  // Far background 0.0, subject 0.3, a cup slightly in front 0.45, table edge 1.0.
  const depth = new Float32Array(100);
  depth.fill(0.0, 0, 40);
  depth.fill(0.3, 40, 70);
  depth.fill(0.45, 70, 85);
  depth.fill(1.0, 85, 100);
  const coc = circleOfConfusion(depth, null, 0.3);
  assert.ok(Math.abs(coc[0] - 1) < 1e-6); // far background: full blur
  assert.ok(Math.abs(coc[99] + 1) < 1e-6); // nearest objects: full (foreground = 1)
  assert.ok(coc[75] < 0 && coc[75] > -0.25, `cup just in front: ${coc[75]}`);
});

test('closer objects blur more: blur is proportional to the disparity difference', () => {
  const depth = Float32Array.from([0.05, 0.5, 0.6, 0.7, 0.9]);
  const coc = circleOfConfusion(depth, null, 0.5);
  // Never less blur for a closer object (the nearest ones share the cap).
  assert.ok(coc[2] < 0 && coc[3] < coc[2] && coc[4] <= coc[3], `${[...coc]}`);
});

test('blur levels: weights for any blur amount sum to 1 and pick the two nearest levels', () => {
  for (let m = 0; m <= FOREGROUND_MAX; m += 0.01) {
    const weights = BLUR_LEVELS.map((L) => levelWeight(m, L));
    const sum = weights.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-6, `m=${m} sum=${sum}`);
    assert.ok(weights.filter((v) => v > 0).length <= 2);
  }
  assert.equal(levelWeight(0.25, 0.25), 1);
  assert.ok(Math.abs(levelWeight(0.75, 0.5) - 0.5) < 1e-9 && Math.abs(levelWeight(0.75, 1) - 0.5) < 1e-9);
});

test('resizeMap preserves a gradient', () => {
  const src = Float32Array.from([0, 1, 2, 3]); // 4 x 1
  const out = resizeMap(src, 4, 1, 8, 1);
  for (let i = 1; i < out.length; i++) assert.ok(out[i] >= out[i - 1]);
  assert.ok(Math.abs(out[0]) < 1e-6 && Math.abs(out[7] - 3) < 1e-6);
});

test('selected things far from the focus plane still blur; brushed areas always stay sharp', () => {
  const { depth, w, h } = scene();
  // Detection lumped the table in with the person.
  const matte = new Float32Array(w * h);
  for (let y = 20; y < h; y++) for (let x = 10; x < 30; x++) matte[y * w + x] = 1;
  const brushed = new Float32Array(w * h);
  brushed[55 * w + 25] = 1; // the user painted one table pixel to keep it sharp
  const coc = circleOfConfusion(depth, matte, 0.5, { sharp: brushed });
  assert.equal(coc[30 * w + 20], 0); // the person (selected, at the focus plane): sharp
  assert.ok(coc[55 * w + 20] < -0.5, 'the selected table in front still blurs');
  assert.equal(coc[55 * w + 25], 0); // …except where the user brushed it
});

test('falloff blurs objects a little behind or in front of the subject sooner, keeping the extremes', () => {
  // Far background 0.0, a wall a little behind 0.2, subject 0.3, cup a little in front 0.45, table edge 1.0.
  const depth = new Float32Array(100);
  depth.fill(0.0, 0, 30);
  depth.fill(0.2, 30, 45);
  depth.fill(0.3, 45, 70);
  depth.fill(0.45, 70, 85);
  depth.fill(1.0, 85, 100);
  const linear = circleOfConfusion(depth, null, 0.3, { falloff: 0 });
  const strong = circleOfConfusion(depth, null, 0.3, { falloff: 0.8 });
  assert.ok(strong[40] > linear[40] * 1.5, `wall: ${linear[40]} -> ${strong[40]}`);
  assert.ok(strong[75] < linear[75] * 1.5 && Math.abs(strong[75]) > Math.abs(linear[75]) * 1.5, `cup: ${linear[75]} -> ${strong[75]}`);
  assert.ok(Math.abs(strong[0] - 1) < 1e-6 && Math.abs(strong[99] + 1) < 1e-6); // extremes unchanged
  assert.equal(strong[50], 0); // focus plane still sharp
  assert.equal(falloffExponent(0), 1);
});

test('areas marked to blur get blurred even at the focus plane', () => {
  const { depth, matte, w, h } = scene();
  const blur = new Float32Array(w * h);
  blur[30 * w + 5] = 0.6; // same plane as the subject, but the user erased it
  blur[55 * w + 5] = 0.2; // in front, already blurrier than that
  const base = circleOfConfusion(depth, matte, 0.5);
  const coc = circleOfConfusion(depth, matte, 0.5, { blur });
  assert.ok(Math.abs(coc[30 * w + 5] - 0.6) < 1e-6);
  assert.equal(coc[55 * w + 5], base[55 * w + 5]); // never less blur than the depth gives
});

test('background and foreground scale independently (either can be off)', () => {
  const { depth, matte } = scene();
  const both = circleOfConfusion(depth, matte, 0.5);
  const fgOnly = circleOfConfusion(depth, matte, 0.5, { background: 0 });
  const bgHalf = circleOfConfusion(depth, matte, 0.5, { background: 0.5, foreground: 0 });
  for (let i = 0; i < both.length; i++) {
    if (both[i] > 0) {
      assert.equal(fgOnly[i], 0);
      assert.ok(Math.abs(bgHalf[i] - both[i] / 2) < 1e-6);
    } else if (both[i] < 0) {
      assert.equal(fgOnly[i], both[i]);
      assert.equal(bgHalf[i], 0);
    }
  }
});

test('people stay sharp at any depth; only selected things beyond them follow the focus plane', () => {
  const { depth, w, h } = scene();
  // Two people: one at the focus plane, one well behind it (as when one leans
  // behind the other), plus a table DeepLab lumped in with them.
  const far = 0.2;
  for (let y = 20; y < 40; y++) for (let x = 30; x < 40; x++) depth[y * w + x] = far;
  const people = new Float32Array(w * h);
  for (let y = 20; y < 40; y++) for (let x = 10; x < 40; x++) people[y * w + x] = 1;
  const matte = Float32Array.from(people);
  for (let y = 40; y < h; y++) for (let x = 10; x < 30; x++) matte[y * w + x] = 1;

  const without = circleOfConfusion(depth, matte, 0.5);
  assert.ok(without[30 * w + 35] > 0.3, 'by depth alone, the person behind would blur');

  const coc = circleOfConfusion(depth, matte, 0.5, { subject: people });
  assert.equal(coc[30 * w + 20], 0); // the person at the focus plane
  assert.equal(coc[30 * w + 35], 0); // the person behind: sharp too
  assert.ok(coc[55 * w + 20] < -0.5, 'the lumped-in table in front still blurs');
  assert.ok(coc[5 * w + 35] > 0.3, 'the background still blurs');

  // Erasing part of a person (the matte) still blurs it.
  const erased = Float32Array.from(matte);
  erased[30 * w + 35] = 0;
  assert.ok(circleOfConfusion(depth, erased, 0.5, { subject: people })[30 * w + 35] > 0.3);
});
