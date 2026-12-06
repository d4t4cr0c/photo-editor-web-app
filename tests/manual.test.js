import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MANUAL_DEFAULTS,
  isManualIdentity,
  manualPre,
  manualToneCurve,
  manualPrePixel,
  manualPostPixel,
  gradePixels,
  buildLut,
  applyLut,
  linearToOklab,
  srgbToLinear,
  shoulder,
  localToneBase,
  manualBeforeLocal,
  linearToSrgb,
} from '../src/lib/film.js';
import { LOOKS } from '../src/lib/looks.js';

const m = (over) => ({ ...MANUAL_DEFAULTS, ...over });
const ok = (rgb01) => linearToOklab(...rgb01.map(srgbToLinear));
const curveAt = (curve, x) => curve[Math.round(x * (curve.length - 1))];

test('all-zero manual settings change nothing', () => {
  assert.ok(isManualIdentity(MANUAL_DEFAULTS));
  assert.ok(!isManualIdentity(m({ contrast: 5 })));
  const pre = manualPre(MANUAL_DEFAULTS);
  const curve = manualToneCurve(MANUAL_DEFAULTS);
  for (const rgb of [[0, 0, 0], [0.2, 0.5, 0.8], [1, 1, 1], [0.93, 0.4, 0.1]]) {
    const out = manualPostPixel(MANUAL_DEFAULTS, curve, manualPrePixel(pre, rgb));
    rgb.forEach((v, i) => assert.ok(Math.abs(out[i] - v) < 1e-3, `${rgb} -> ${out}`));
  }
});

test('contrast steepens or flattens midtones around a fixed mid-grey and end points', () => {
  for (const c of [-100, -40, 40, 100]) {
    const curve = manualToneCurve(m({ contrast: c }));
    assert.ok(Math.abs(curveAt(curve, 0.5) - 0.5) < 2e-3);
    assert.ok(curveAt(curve, 0) < 1e-6 && curveAt(curve, 1) > 1 - 1e-6);
    const slope = (curveAt(curve, 0.55) - curveAt(curve, 0.45)) / 0.1;
    if (c > 0) assert.ok(slope > 1.1, `contrast ${c} slope ${slope}`);
    else assert.ok(slope < 0.9, `contrast ${c} slope ${slope}`);
  }
});

test('the global curve handles blacks; highlights and shadows are local, not in the curve', () => {
  const base = manualToneCurve(MANUAL_DEFAULTS);
  const bl = manualToneCurve(m({ blacks: 100 }));
  assert.ok(curveAt(bl, 0.02) > curveAt(base, 0.02) + 0.05); // blacks lifted (faded)
  assert.ok(Math.abs(curveAt(bl, 0.7) - curveAt(base, 0.7)) < 1e-3);
  const hs = manualToneCurve(m({ highlights: -100, shadows: 100 }));
  for (let i = 0; i < base.length; i++) assert.ok(Math.abs(hs[i] - base[i]) < 1e-6);
});

test('every tone curve keeps tone order at the extremes', () => {
  for (const over of [{ contrast: 100, shadows: -100, blacks: -100 }, { contrast: -100, highlights: 100, shadows: 100, blacks: 100 }]) {
    const curve = manualToneCurve(m(over));
    for (let i = 1; i < curve.length; i++) assert.ok(curve[i] >= curve[i - 1]);
  }
});

test('exposure is in stops and rolls highlights off instead of clipping', () => {
  const pre = manualPre(m({ exposure: 1 }));
  const mid = manualPrePixel(pre, [0.46, 0.46, 0.46]); // ~18% grey
  assert.ok(Math.abs(srgbToLinear(mid[0]) - 2 * srgbToLinear(0.46)) < 0.01, 'one stop doubles linear light');
  // Two bright tones that would both clip stay distinguishable.
  const a = manualPrePixel(pre, [0.85, 0.85, 0.85])[0];
  const b = manualPrePixel(pre, [0.95, 0.95, 0.95])[0];
  assert.ok(b > a && b < 1, `${a} ${b}`);
  assert.equal(shoulder(0.5, 1), 0.5); // below the knee: untouched
});

test('temperature warms or cools without changing brightness', () => {
  const grey = [0.5, 0.5, 0.5];
  const warm = manualPrePixel(manualPre(m({ temperature: 50 })), grey);
  const cool = manualPrePixel(manualPre(m({ temperature: -50 })), grey);
  assert.ok(ok(warm)[2] > 0.01 && ok(cool)[2] < -0.01); // OKLab b: + yellow, − blue
  assert.ok(Math.abs(ok(warm)[0] - ok(grey)[0]) < 0.01);
  const magenta = manualPrePixel(manualPre(m({ tint: 50 })), grey);
  assert.ok(ok(magenta)[1] > 0.01); // OKLab a: + magenta
});

test('saturation scales chroma; vibrance favours muted colours; hue is preserved', () => {
  const curve = manualToneCurve(MANUAL_DEFAULTS);
  const muted = [0.55, 0.5, 0.45];
  const vivid = [0.9, 0.2, 0.1];
  const C = (rgb) => Math.hypot(ok(rgb)[1], ok(rgb)[2]);
  const hue = (rgb) => Math.atan2(ok(rgb)[2], ok(rgb)[1]);
  assert.equal(C(manualPostPixel(m({ saturation: -100 }), curve, vivid)) < 0.005, true);
  const vMuted = C(manualPostPixel(m({ vibrance: 60 }), curve, muted)) / C(muted);
  const vVivid = C(manualPostPixel(m({ vibrance: 60 }), curve, vivid)) / C(vivid);
  assert.ok(vMuted > 1.4 && vVivid < 1.15, `${vMuted} ${vVivid}`);
  assert.ok(Math.abs(hue(manualPostPixel(m({ saturation: 30 }), curve, muted)) - hue(muted)) < 0.03);
});

test('manual contrast continues from a film look instead of replacing it', () => {
  const look = LOOKS.find((l) => l.id === 'vivid-slide');
  const lut = buildLut({ look });
  const ramp = (manual) => {
    const px = new Uint8ClampedArray(256 * 4);
    for (let v = 0; v < 256; v++) px.set([v, v, v, 255], v * 4);
    gradePixels(px, lut, manual);
    return (px[170 * 4] - px[85 * 4]) / 85; // midtone slope
  };
  const lookOnly = ramp(MANUAL_DEFAULTS);
  const plain = (() => {
    const px = new Uint8ClampedArray(256 * 4);
    for (let v = 0; v < 256; v++) px.set([v, v, v, 255], v * 4);
    applyLut(px, buildLut({}));
    return (px[170 * 4] - px[85 * 4]) / 85;
  })();
  assert.ok(lookOnly > plain, 'the look itself adds contrast');
  assert.ok(ramp(m({ contrast: 40 })) > lookOnly, 'more contrast on top of the look');
  assert.ok(ramp(m({ contrast: -40 })) < lookOnly, 'less contrast, starting from the look');
});

test('CPU grade with zero manual settings matches the plain LUT', () => {
  const lut = buildLut({ look: LOOKS[0] });
  const a = new Uint8ClampedArray(4 * 500);
  for (let i = 0; i < a.length; i++) a[i] = (i * 73) % 256;
  const b = Uint8ClampedArray.from(a);
  applyLut(a, lut);
  gradePixels(b, lut, { ...MANUAL_DEFAULTS });
  assert.deepEqual(a, b);
});

// ---------- Local highlights / shadows ----------

/**
 * Two-region test scene in linear light: a dark textured half (left) next to a
 * bright textured half (right), with a sharp edge between them. Texture is
 * ±0.3 stop stripes, like fabric or foliage.
 */
function twoRegionScene(w = 240, h = 60) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const lin = (x) => {
    const dark = x < w / 2;
    const level = dark ? 0.012 : 0.45;
    const texture = 2 ** (0.3 * Math.sin(x * 1.3));
    return dark ? [level * texture, level * texture * 0.8, level * texture * 0.6] : [level * texture, level * texture, level * texture];
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = lin(x);
      rgba.set([...c.map((v) => Math.round(linearToSrgb(v) * 255)), 255], (y * w + x) * 4);
    }
  }
  return { rgba, w, h };
}

function gradeScene(scene, manual) {
  const lut = buildLut({});
  const local = localToneBase(scene.rgba, scene.w, scene.h);
  const out = Uint8ClampedArray.from(scene.rgba);
  gradePixels(out, lut, manual, local, scene.w);
  return out;
}

/** log2 luminance per column of the middle row. */
function rowStops(rgba, w, h) {
  const y = Math.floor(h / 2);
  return Array.from({ length: w }, (_, x) => {
    const p = (y * w + x) * 4;
    const [r, g, b] = [rgba[p], rgba[p + 1], rgba[p + 2]].map((v) => srgbToLinear(v / 255));
    return Math.log2(0.2126 * r + 0.7152 * g + 0.0722 * b + 1e-6);
  });
}

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const spread = (a) => Math.max(...a) - Math.min(...a);

test('shadows lift a dark region as a whole, keeping its texture and leaving the bright region alone', () => {
  const scene = twoRegionScene();
  const { w, h } = scene;
  const before = rowStops(scene.rgba, w, h);
  const after = rowStops(gradeScene(scene, m({ shadows: 100 })), w, h);
  const darkIn = before.slice(10, 100);
  const darkOut = after.slice(10, 100);
  const brightIn = before.slice(140, 230);
  const brightOut = after.slice(140, 230);
  assert.ok(mean(darkOut) - mean(darkIn) > 0.9, `dark region lifted ${(mean(darkOut) - mean(darkIn)).toFixed(2)} stops`);
  // Texture kept: the stripes' spread in stops is unchanged (a global curve would flatten it).
  assert.ok(Math.abs(spread(darkOut) - spread(darkIn)) < 0.12, `texture ${spread(darkIn).toFixed(2)} -> ${spread(darkOut).toFixed(2)}`);
  assert.ok(Math.abs(mean(brightOut) - mean(brightIn)) < 0.05, 'bright region unchanged');
  // No halo: bright pixels right next to the edge are not brightened.
  const nearEdge = after.slice(121, 130).map((v, i) => v - before[121 + i]);
  assert.ok(Math.max(...nearEdge) < 0.15, `halo ${Math.max(...nearEdge).toFixed(2)} stops`);
});

test('highlights recover a bright region as a whole, keeping its texture and leaving shadows alone', () => {
  const scene = twoRegionScene();
  const { w, h } = scene;
  const before = rowStops(scene.rgba, w, h);
  const after = rowStops(gradeScene(scene, m({ highlights: -100 })), w, h);
  const bright = [140, 230];
  const dark = [10, 100];
  const d = (r) => mean(after.slice(...r)) - mean(before.slice(...r));
  assert.ok(d(bright) < -0.6, `bright region darkened ${d(bright).toFixed(2)} stops`);
  assert.ok(Math.abs(spread(after.slice(...bright)) - spread(before.slice(...bright))) < 0.12);
  assert.ok(Math.abs(d(dark)) < 0.05, 'dark region unchanged');
  const nearEdge = after.slice(110, 119).map((v, i) => v - before[110 + i]);
  assert.ok(Math.min(...nearEdge) > -0.15, `halo ${Math.min(...nearEdge).toFixed(2)} stops`);
});

test('local tone keeps colour: lifted shadows keep their hue', () => {
  const scene = twoRegionScene();
  const out = gradeScene(scene, m({ shadows: 100 }));
  const p = (30 * scene.w + 40) * 4; // inside the warm dark region
  const ratio = (px) => srgbToLinear(px[p + 2] / 255) / srgbToLinear(px[p] / 255); // blue/red in linear light
  assert.ok(Math.abs(ratio(out) - ratio(scene.rgba)) < 0.06, `${ratio(scene.rgba)} -> ${ratio(out)}`);
});

test('base layer only uses settings that apply before highlights/shadows', () => {
  const before = manualBeforeLocal(m({ exposure: 0.5, temperature: 20, highlights: -40, shadows: 60, contrast: 30, saturation: 10 }));
  assert.deepEqual(
    { e: before.exposure, t: before.temperature, h: before.highlights, s: before.shadows, c: before.contrast, sat: before.saturation },
    { e: 0.5, t: 20, h: 0, s: 0, c: 0, sat: 0 },
  );
});

test('highlight recovery leaves blown-out white alone (no grey backdrops)', () => {
  const w = 120;
  const h = 40;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set(x < 60 ? [255, 255, 255, 255] : [220, 205, 180, 255], (y * w + x) * 4);
  const out = gradeScene({ rgba, w, h }, m({ highlights: -100 }));
  const px = (x) => out[(20 * w + x) * 4 + 1];
  assert.ok(px(20) >= 250, `white became ${px(20)}`);
  assert.ok(px(100) < 205 - 10, `bright detail recovered ${205} -> ${px(100)}`);
});

// ---------- Clarity ----------

/** A midtone region with ±0.3 stop texture beside a flat region. */
function textureScene(w = 240, h = 40) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const textured = x < w / 2;
      const Y = 0.18 * (textured ? 2 ** (0.3 * Math.sin(x * 1.3)) : 1);
      const v = Math.round(linearToSrgb(Y) * 255);
      rgba.set([v, Math.round(v * 0.9), Math.round(v * 0.8), 255], (y * w + x) * 4);
    }
  }
  return { rgba, w, h };
}

test('clarity scales midtone texture up or down without moving region brightness', () => {
  const scene = textureScene();
  const { w, h } = scene;
  const before = rowStops(scene.rgba, w, h);
  const up = rowStops(gradeScene(scene, m({ clarity: 100 })), w, h);
  const down = rowStops(gradeScene(scene, m({ clarity: -100 })), w, h);
  const tex = [20, 100];
  const flat = [140, 230];
  const ratioUp = spread(up.slice(...tex)) / spread(before.slice(...tex));
  const ratioDown = spread(down.slice(...tex)) / spread(before.slice(...tex));
  assert.ok(ratioUp > 1.4, `clarity +100 texture x${ratioUp.toFixed(2)}`);
  assert.ok(ratioDown < 0.6, `clarity -100 texture x${ratioDown.toFixed(2)}`);
  assert.ok(Math.abs(mean(up.slice(...tex)) - mean(before.slice(...tex))) < 0.08, 'region brightness kept');
  assert.ok(Math.abs(mean(up.slice(...flat)) - mean(before.slice(...flat))) < 0.02, 'flat region untouched');
});

test('clarity spares pure white and is part of the local stage', () => {
  const w = 80;
  const h = 20;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set(x % 4 < 2 ? [255, 255, 255, 255] : [235, 235, 235, 255], (y * w + x) * 4);
  const out = gradeScene({ rgba, w, h }, m({ clarity: 100 }));
  assert.equal(out[(10 * w + 0) * 4], 255);
  assert.equal(manualBeforeLocal(m({ clarity: 50 })).clarity, 0);
});
