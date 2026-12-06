import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  srgbToLinear,
  linearToSrgb,
  linearToOklab,
  oklabToLinear,
  adaptationMatrix,
  makeCurve,
  analyzeImage,
  buildLut,
  applyLut,
  makeGrain,
  applyGrain,
  latticeGauss,
  blendLuts,
  selectCorrections,
  describeAnalysis,
} from '../src/lib/film.js';
import { LOOKS } from '../src/lib/looks.js';

const COLOR_LOOKS = LOOKS.filter((l) => !l.mono);

function lutColor(lut, r, g, b) {
  const px = Uint8ClampedArray.from([r, g, b, 255]);
  applyLut(px, lut);
  return [px[0], px[1], px[2]];
}

function oklabOf(rgb8) {
  return linearToOklab(...rgb8.map((v) => srgbToLinear(v / 255)));
}

function randomColors(n, seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  return Array.from({ length: n }, () => [rnd() * 255, rnd() * 255, rnd() * 255].map(Math.round));
}

test('sRGB and OKLab conversions round-trip', () => {
  for (const v of [0, 0.002, 0.04, 0.2, 0.5, 0.9, 1]) {
    assert.ok(Math.abs(linearToSrgb(srgbToLinear(v)) - v) < 1e-6);
  }
  for (const rgb of [[0.2, 0.5, 0.8], [1, 0, 0], [0.01, 0.02, 0.03]]) {
    const back = oklabToLinear(...linearToOklab(...rgb));
    rgb.forEach((v, i) => assert.ok(Math.abs(back[i] - v) < 1e-5));
  }
  const [L, a, b] = linearToOklab(0.18, 0.18, 0.18);
  assert.ok(Math.abs(a) < 1e-4 && Math.abs(b) < 1e-4 && L > 0.5 && L < 0.6);
});

test('Bradford adaptation maps the source white onto the target white', () => {
  const warm = [1.0, 0.85, 0.6];
  const M = adaptationMatrix(warm, [1, 1, 1]);
  const out = M.map((row) => row[0] * warm[0] + row[1] * warm[1] + row[2] * warm[2]);
  assert.ok(Math.abs(out[0] - out[1]) < 1e-3 && Math.abs(out[1] - out[2]) < 1e-3, `${out}`);
});

test('monotone curve passes through its control points and never decreases', () => {
  const pts = [[0, 0.03], [0.25, 0.26], [0.5, 0.51], [0.75, 0.76], [1, 0.96]];
  const t = makeCurve(pts);
  for (const [x, y] of pts) assert.ok(Math.abs(t[Math.round(x * (t.length - 1))] - y) < 2e-3);
  for (let i = 1; i < t.length; i++) assert.ok(t[i] >= t[i - 1] - 1e-7);
});

test('with no correction and no look the LUT is the identity', () => {
  const lut = buildLut({});
  for (const c of randomColors(500)) {
    const out = lutColor(lut, ...c);
    c.forEach((v, i) => assert.ok(Math.abs(out[i] - v) <= 1, `${c} -> ${out}`));
  }
});

test('every look keeps greys near-neutral and mid-grey near mid-grey', () => {
  for (const look of LOOKS) {
    const lut = buildLut({ look });
    for (const v of [20, 60, 118, 180, 235]) {
      const [L, a, b] = oklabOf(lutColor(lut, v, v, v));
      assert.ok(Math.hypot(a, b) < 0.02, `${look.id} grey ${v} tinted by ${Math.hypot(a, b).toFixed(4)}`);
      if (v === 118) {
        const [L0] = oklabOf([v, v, v]);
        assert.ok(Math.abs(L - L0) < 0.03, `${look.id} shifts mid-grey by ${(L - L0).toFixed(3)}`);
      }
    }
  }
});

test('every look keeps tone order: a grey ramp never gets darker as input gets brighter', () => {
  for (const look of LOOKS) {
    const lut = buildLut({ look });
    let prev = -1;
    for (let v = 0; v <= 255; v += 3) {
      const [L] = oklabOf(lutColor(lut, v, v, v));
      assert.ok(L >= prev - 1e-3, `${look.id} non-monotonic at ${v}`);
      prev = L;
    }
  }
});

/** Colours as they occur in photos: OKLab with moderate chroma (seeded, in gamut). */
function photoColors(n, seed = 11) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out = [];
  while (out.length < n) {
    const L = 0.2 + 0.7 * rnd();
    const C = 0.15 * Math.sqrt(rnd());
    const h = 2 * Math.PI * rnd();
    const lin = oklabToLinear(L, C * Math.cos(h), C * Math.sin(h));
    if (lin.every((v) => v >= 0 && v <= 1)) out.push(lin.map((v) => Math.round(linearToSrgb(v) * 255)));
  }
  return out;
}

const deltaE = (c1, c2) => {
  const a = oklabOf(c1);
  const b = oklabOf(c2);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
};

test('colour looks stay subtle on photo-like colours (no heavy-handed filters)', () => {
  // ΔE(OK) ≈ 0.02 is a just-noticeable difference; typical social-media filters sit far above 0.06.
  const colors = photoColors(2000);
  for (const look of COLOR_LOOKS) {
    const lut = buildLut({ look });
    const ds = colors.map((c) => deltaE(c, lutColor(lut, ...c)));
    const mean = ds.reduce((s, d) => s + d, 0) / ds.length;
    assert.ok(mean < 0.045, `${look.id} mean ΔE ${mean.toFixed(4)}`);
    assert.ok(Math.max(...ds) < 0.1, `${look.id} max ΔE ${Math.max(...ds).toFixed(4)}`);
  }
});

test('colour looks keep skin tones close to the original', () => {
  const skin = [[241, 194, 170], [224, 172, 150], [198, 134, 108], [141, 85, 60], [110, 68, 50]];
  for (const look of COLOR_LOOKS) {
    const lut = buildLut({ look });
    for (const c of skin) {
      const d = deltaE(c, lutColor(lut, ...c));
      assert.ok(d < 0.045, `${look.id} moves skin ${c} by ${d.toFixed(4)}`);
    }
  }
});

test('blending auto-only and full-look LUTs equals building at that strength', () => {
  const look = LOOKS[1];
  const blended = blendLuts(buildLut({}), buildLut({ look }), 0.4);
  const direct = buildLut({ look, strength: 0.4 });
  for (let i = 0; i < direct.data.length; i++) assert.ok(Math.abs(blended.data[i] - direct.data[i]) < 1e-5);
});

test('look strength 0 equals no look', () => {
  const look = LOOKS[0];
  const a = buildLut({ look, strength: 0 });
  const b = buildLut({});
  for (let i = 0; i < a.data.length; i++) assert.ok(Math.abs(a.data[i] - b.data[i]) < 1e-6);
});

test('mono look outputs equal channels', () => {
  const lut = buildLut({ look: LOOKS.find((l) => l.mono) });
  for (const c of randomColors(200)) {
    const [r, g, b] = lutColor(lut, ...c);
    assert.ok(Math.abs(r - g) <= 1 && Math.abs(g - b) <= 1);
  }
});

function syntheticScene(cast, w = 120, h = 80) {
  // Grey card plus colourful patches, lit by a coloured light.
  const rgba = new Uint8ClampedArray(w * h * 4);
  const patches = [[0.18, 0.18, 0.18], [0.5, 0.5, 0.5], [0.05, 0.05, 0.05], [0.4, 0.1, 0.08], [0.1, 0.3, 0.1], [0.08, 0.12, 0.4], [0.7, 0.6, 0.2]];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const patch = patches[Math.floor((x / w) * patches.length)];
      const shade = 0.6 + 0.8 * (y / h);
      const j = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) rgba[j + c] = Math.round(linearToSrgb(patch[c] * cast[c] * shade) * 255);
      rgba[j + 3] = 255;
    }
  }
  return { rgba, w, h };
}

test('auto exposure lifts a clearly underexposed photo, gently', () => {
  const dark = syntheticScene([0.25, 0.25, 0.25]);
  const an = analyzeImage(dark.rgba, dark.w, dark.h);
  assert.ok(an.exposureEV > 0.1 && an.exposureEV <= 0.4, `ev ${an.exposureEV}`);
});

test('auto white balance substantially reduces a moderate cast', () => {
  const cast = [1.0, 0.92, 0.75]; // warm, like late-afternoon light
  const { rgba, w, h } = syntheticScene(cast);
  const an = analyzeImage(rgba, w, h);
  assert.ok(an.wbStrength > 0.3, `strength ${an.wbStrength}`);
  const lut = buildLut({ analysis: an });
  const grey = [0.18 * cast[0], 0.18 * cast[1], 0.18 * cast[2]].map((v) => Math.round(linearToSrgb(v) * 255));
  const before = oklabOf(grey);
  const after = oklabOf(lutColor(lut, ...grey));
  const cBefore = Math.hypot(before[1], before[2]);
  const cAfter = Math.hypot(after[1], after[2]);
  assert.ok(cAfter < cBefore * 0.5, `cast ${cBefore.toFixed(4)} -> ${cAfter.toFixed(4)}`);
});

test('auto correction leaves a balanced image essentially alone', () => {
  const { rgba, w, h } = syntheticScene([1, 1, 1]);
  const an = analyzeImage(rgba, w, h);
  const lut = buildLut({ analysis: an });
  assert.equal(an.exposureEV, 0);
  for (const c of randomColors(300)) assert.ok(deltaE(c, lutColor(lut, ...c)) < 0.01);
});

test('grain noise is deterministic, unit-variance, zero-mean, and absent at amount 0', () => {
  assert.deepEqual(latticeGauss(10, 20, 3), latticeGauss(10, 20, 3));
  assert.notDeepEqual(latticeGauss(10, 20, 3), latticeGauss(11, 20, 3));
  let sum = 0;
  let sq = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const [a] = latticeGauss(i % 200, Math.floor(i / 200), 1);
    sum += a;
    sq += a * a;
  }
  assert.ok(Math.abs(sum / N) < 0.03, `mean ${sum / N}`);
  assert.ok(Math.abs(sq / N - 1) < 0.05, `variance ${sq / N}`);

  const w = 64;
  const h = 64;
  const flat = new Uint8ClampedArray(w * h * 4).fill(128);
  const untouched = Uint8ClampedArray.from(flat);
  applyGrain(flat, makeGrain(w, h, 3), 0);
  assert.deepEqual(flat, untouched);
  applyGrain(flat, makeGrain(w, h, 3), 1);
  assert.notDeepEqual(flat, untouched);
});

test('grain strength is uniform across the interpolated grid (no visible lattice)', () => {
  // 7500 px wide -> 2.5 px grain cells, so most pixels are interpolated.
  const w = 7500;
  const h = 4;
  const grain = makeGrain(w, h, 5);
  const img = new Uint8ClampedArray(w * h * 4).fill(128);
  applyGrain(img, grain, 1);
  // Compare noise energy at on-grid vs between-grid columns.
  let onGrid = 0, onN = 0, between = 0, betweenN = 0;
  for (let x = 0; x < w; x++) {
    const frac = (x / grain.cell) % 1;
    const d = (img[(1 * w + x) * 4 + 1] - 128) ** 2;
    if (frac < 0.1) { onGrid += d; onN++; } else if (Math.abs(frac - 0.5) < 0.1) { between += d; betweenN++; }
  }
  const ratio = between / betweenN / (onGrid / onN);
  assert.ok(ratio > 0.8 && ratio < 1.25, `variance ratio ${ratio.toFixed(3)}`);
});

test('auto correction keeps pure white white', () => {
  const { rgba, w, h } = syntheticScene([1.0, 0.92, 0.75]);
  const lut = buildLut({ analysis: analyzeImage(rgba, w, h) });
  assert.deepEqual(lutColor(lut, 255, 255, 255), [255, 255, 255]);
});

test('auto white balance trusts a backdrop clipped to neutral white', () => {
  // Cream subject (like an owl's chest) on a studio backdrop blown out to pure white.
  const w = 100;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const j = (y * w + x) * 4;
      const inSubject = Math.hypot(x - 50, y - 55) < 40;
      const px = inSubject ? (y > 70 ? [221, 205, 179] : [90, 70, 55]) : [255, 255, 255];
      rgba.set([...px, 255], j);
    }
  }
  const an = analyzeImage(rgba, w, h);
  assert.equal(an.wbStrength, 0, `strength ${an.wbStrength}`);
});

test('auto white balance is not fooled by a warm subject on a neutral background', () => {
  // Brown subject (like an owl's feathers) filling most of the frame, on a white backdrop.
  const w = 100;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inSubject = Math.hypot(x - 50, y - 55) < 42;
      const shade = 0.7 + 0.3 * (y / h);
      const lin = inSubject ? [0.12, 0.07, 0.035] : [0.8, 0.8, 0.8];
      const j = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) rgba[j + c] = Math.round(linearToSrgb(lin[c] * shade) * 255);
      rgba[j + 3] = 255;
    }
  }
  const an = analyzeImage(rgba, w, h);
  const lut = buildLut({ analysis: an });
  const white = [0.8 * 0.85, 0.8 * 0.85, 0.8 * 0.85].map((v) => Math.round(linearToSrgb(v) * 255));
  const out = oklabOf(lutColor(lut, ...white));
  assert.ok(Math.hypot(out[1], out[2]) < 0.006, `backdrop tinted by ${Math.hypot(out[1], out[2]).toFixed(4)}`);
});

test('auto exposure leaves a bright but well-exposed photo alone', () => {
  const bright = syntheticScene([1.6, 1.6, 1.6]); // median well above mid-grey, nothing washed out
  assert.equal(analyzeImage(bright.rgba, bright.w, bright.h).exposureEV, 0);
});

test('corrections can be enabled separately (film looks use exposure only)', () => {
  const cast = [1.0, 0.92, 0.75];
  const { rgba, w, h } = syntheticScene(cast);
  const an = analyzeImage(rgba, w, h);
  assert.ok(an.wbStrength > 0.3);
  assert.equal(selectCorrections(an, { whiteBalance: false, exposure: false }), null);

  const look = LOOKS.find((l) => l.id === 'portrait');
  const exposureOnly = buildLut({ analysis: selectCorrections(an, { whiteBalance: false }), look });
  const lookOnly = buildLut({ look });
  assert.equal(an.exposureEV, 0); // so exposure-only equals no correction here
  for (let i = 0; i < exposureOnly.data.length; i++) assert.ok(Math.abs(exposureOnly.data[i] - lookOnly.data[i]) < 1e-6);

  assert.match(describeAnalysis(selectCorrections(an)), /reduced warm cast/);
  assert.equal(describeAnalysis(selectCorrections(an, { whiteBalance: false })), '');
});

test('a crop can reuse the whole photo’s white balance while measuring its own exposure', () => {
  const whole = syntheticScene([1.0, 0.92, 0.75]);
  const wholeAn = analyzeImage(whole.rgba, whole.w, whole.h);
  // A dark, strongly coloured crop: no neutral surfaces of its own.
  const w = 64;
  const h = 64;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([40, 22, 12, 255], i * 4);
  const own = analyzeImage(rgba, w, h);
  const crop = analyzeImage(rgba, w, h, { whiteBalanceFrom: wholeAn });
  assert.deepEqual(crop.wbMatrix, wholeAn.wbMatrix);
  assert.equal(crop.wbStrength, wholeAn.wbStrength);
  assert.deepEqual(crop.illuminant, wholeAn.illuminant);
  assert.ok(crop.exposureEV > 0.1, `crop exposure ${crop.exposureEV}`); // measured on the dark crop
  assert.notEqual(crop.exposureEV, wholeAn.exposureEV);
  assert.ok(own.exposureEV > 0.1);
});
