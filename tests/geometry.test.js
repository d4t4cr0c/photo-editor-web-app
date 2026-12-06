import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IDENTITY,
  isIdentity,
  frameSize,
  outputSize,
  geometryMatrix,
  invert,
  apply,
  cropFits,
  cropAspect,
  maxCrop,
  fitCrop,
  cropAround,
  rotateQuarter,
  flip,
  setAngle,
  dragCrop,
  snapCrop,
  sourceRegion,
} from '../src/lib/geometry.js';

const W = 400;
const H = 300;
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const closePt = (p, q, eps = 1e-6) => (close(p[0], q[0], eps), close(p[1], q[1], eps));
const g = (o) => ({ ...IDENTITY, crop: { ...IDENTITY.crop }, ...o });

test('identity maps every pixel to itself', () => {
  assert.ok(isIdentity(IDENTITY));
  const m = geometryMatrix(IDENTITY, W, H);
  closePt(apply(m, 0, 0), [0, 0]);
  closePt(apply(m, 123, 45), [123, 45]);
  assert.deepEqual(outputSize(IDENTITY, W, H), [W, H]);
});

test('a clockwise quarter turn swaps the size and moves the top-left corner to the top-right', () => {
  const r = rotateQuarter(IDENTITY, 1);
  assert.deepEqual(frameSize(r, W, H), [H, W]);
  assert.deepEqual(outputSize(r, W, H), [H, W]);
  const m = geometryMatrix(r, W, H);
  closePt(apply(m, 0, 0), [H, 0]);
  closePt(apply(m, W, H), [0, W]);
  // Four turns are back to the start, either way round.
  let back = IDENTITY;
  for (let i = 0; i < 4; i++) back = rotateQuarter(back, -1);
  assert.ok(isIdentity(back));
});

test('flips mirror what is shown, even after a turn', () => {
  const m = geometryMatrix(flip(IDENTITY, 'h'), W, H);
  closePt(apply(m, 0, 0), [W, 0]);
  // Turned, then flipped horizontally: the shown image's left and right swap.
  const turned = rotateQuarter(IDENTITY, 1);
  const a = geometryMatrix(turned, W, H);
  const b = geometryMatrix(flip(turned, 'h'), W, H);
  const [x, y] = apply(a, 10, 20);
  closePt(apply(b, 10, 20), [H - x, y]);
  // Flipping twice undoes it; flipping both ways is a half turn.
  assert.ok(isIdentity(flip(flip(IDENTITY, 'v'), 'v')));
  const both = geometryMatrix(flip(flip(IDENTITY, 'h'), 'v'), W, H);
  const half = geometryMatrix(rotateQuarter(rotateQuarter(IDENTITY, 1), 1), W, H);
  closePt(apply(both, 30, 40), apply(half, 30, 40));
});

test('the matrix inverse maps output pixels back to the source', () => {
  const geo = setAngle(flip(rotateQuarter(IDENTITY, -1), 'v'), 7.5, W, H);
  const m = geometryMatrix(geo, W, H);
  const inv = invert(m);
  closePt(apply(inv, ...apply(m, 77, 201)), [77, 201]);
});

test('a crop selects that part of the photo', () => {
  const crop = { x: 0.25, y: 0.5, w: 0.5, h: 0.25 };
  const geo = g({ crop });
  assert.deepEqual(outputSize(geo, W, H), [200, 75]);
  closePt(apply(geometryMatrix(geo, W, H), 100, 150), [0, 0]);
  // Turning keeps the same part of the photo, now turned.
  const turned = rotateQuarter(geo, 1);
  assert.deepEqual(outputSize(turned, W, H), [75, 200]);
  const m = geometryMatrix(turned, W, H);
  // The crop's bottom-left source corner (100, 225) becomes the output's top-left.
  closePt(apply(m, 100, 225), [0, 0]);
});

test('straightening shrinks the crop so no empty corners show', () => {
  assert.ok(cropFits(IDENTITY.crop, IDENTITY, W, H));
  const tilted = setAngle(IDENTITY, 10, W, H);
  assert.equal(tilted.angle, 10);
  assert.ok(!cropFits({ x: 0, y: 0, w: 1, h: 1 }, tilted, W, H));
  assert.ok(cropFits(tilted.crop, tilted, W, H));
  // Same aspect ratio as the photo, as large as possible (touches the rotated edge).
  close(cropAspect(tilted.crop, tilted, W, H), W / H);
  const bigger = { ...tilted.crop, x: tilted.crop.x - 0.01, w: tilted.crop.w + 0.02 };
  assert.ok(!cropFits(bigger, tilted, W, H));
  // Back to 0° restores the whole photo.
  assert.ok(isIdentity(setAngle(tilted, 0, W, H, IDENTITY.crop)));
});

test('the largest centred crop fits for every angle and aspect', () => {
  for (const angle of [-45, -20, -3, 0, 5, 33, 45]) {
    for (const aspect of [null, 1, 4 / 5, 16 / 9, 3]) {
      const geo = g({ angle });
      const crop = maxCrop(aspect, geo, W, H);
      assert.ok(cropFits(crop, geo, W, H, 1e-6), `angle ${angle} aspect ${aspect}`);
      if (aspect) close(cropAspect(crop, geo, W, H), aspect);
      // Growing it by 1% no longer fits.
      const k = 1.01;
      const grown = { x: 0.5 - (crop.w * k) / 2, y: 0.5 - (crop.h * k) / 2, w: crop.w * k, h: crop.h * k };
      assert.ok(!cropFits(grown, geo, W, H), `grown angle ${angle} aspect ${aspect}`);
    }
  }
});

test('fitCrop keeps a crop that fits and shrinks one that does not about its centre', () => {
  const crop = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 };
  assert.deepEqual(fitCrop(crop, IDENTITY, W, H), crop);
  const geo = g({ angle: 20 });
  const big = { x: 0, y: 0.05, w: 0.9, h: 0.9 };
  const fitted = fitCrop(big, geo, W, H);
  assert.ok(cropFits(fitted, geo, W, H));
  close(fitted.x + fitted.w / 2, 0.45);
  close(fitted.w / fitted.h, 1);
});

test('changing the aspect ratio keeps the crop near where it was', () => {
  const crop = cropAround([0.2, 0.5], 1, IDENTITY, W, H);
  close(cropAspect(crop, IDENTITY, W, H), 1);
  close(crop.h, 1); // a square in a landscape photo is full height…
  close(crop.x, 0.2 - crop.w / 2 < 0 ? 0 : 0.2 - crop.w / 2); // …and slides to the left edge
});

test('dragging a corner with a locked aspect keeps the ratio and the opposite corner', () => {
  const start = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 * (4 / 3) * (2 / 3) };
  const aspect = cropAspect(start, IDENTITY, W, H);
  const next = dragCrop(start, 'se', 0.1, 0.02, aspect, IDENTITY, W, H);
  close(next.x, start.x);
  close(next.y, start.y);
  close(cropAspect(next, IDENTITY, W, H), aspect);
  assert.ok(next.w > start.w);
});

test('free edge drags move one side; drags stop at the edge of the photo', () => {
  const start = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
  const wider = dragCrop(start, 'e', 0.1, 0.3, null, IDENTITY, W, H);
  assert.deepEqual(
    Object.values(wider).map((v) => +v.toFixed(6)),
    [0.2, 0.2, 0.6, 0.5],
  );
  const pastEdge = dragCrop(start, 'e', 2, 0, null, IDENTITY, W, H);
  close(pastEdge.x + pastEdge.w, 1, 1e-5);
  const moved = dragCrop(start, 'move', 1, 0.1, null, IDENTITY, W, H);
  close(moved.x + moved.w, 1, 1e-5); // slid to the right edge…
  close(moved.y, 0.3); // …and still moved down
  // A crop can't be dragged inside out or below the minimum size.
  const tiny = dragCrop(start, 'w', 5, 0, null, IDENTITY, W, H);
  assert.ok(tiny.w > 0 && tiny.x + tiny.w <= start.x + start.w + 1e-9);
});

test('dragging on a straightened photo never uncovers empty corners', () => {
  const geo = setAngle(IDENTITY, 12, W, H);
  for (const handle of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'move']) {
    for (const [dx, dy] of [[0.5, 0.5], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5]]) {
      const next = dragCrop(geo.crop, handle, dx, dy, null, geo, W, H);
      assert.ok(cropFits(next, geo, W, H, 1e-5), `${handle} ${dx},${dy}`);
    }
  }
});

test('flipping a straightened, cropped photo mirrors the result exactly', () => {
  const geo = setAngle(rotateQuarter(g({ crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }), 1), -8, W, H, { x: 0.1, y: 0.2, w: 0.5, h: 0.6 });
  const [ow, oh] = outputSize(geo, W, H);
  const a = geometryMatrix(geo, W, H);
  const h = geometryMatrix(flip(geo, 'h'), W, H);
  const v = geometryMatrix(flip(geo, 'v'), W, H);
  for (const [sx, sy] of [[150, 120], [200, 160], [90, 230]]) {
    const [x, y] = apply(a, sx, sy);
    closePt(apply(h, sx, sy), [ow - x, y], 1e-3);
    closePt(apply(v, sx, sy), [x, oh - y], 1e-3);
  }
});

test('snapping moves the crop inward to whole pixels', () => {
  const geo = snapCrop(g({ crop: { x: 0.10001, y: 0.2, w: 0.5, h: 0.333333 } }), W, H);
  const [fw, fh] = frameSize(geo, W, H);
  for (const v of [geo.crop.x * fw, geo.crop.w * fw, geo.crop.y * fh, geo.crop.h * fh]) close(v, Math.round(v), 1e-9);
  assert.ok(geo.crop.x >= 0.10001 && geo.crop.x + geo.crop.w <= 0.60001 + 1e-9);
  assert.deepEqual(snapCrop(IDENTITY, W, H).crop, { x: 0, y: 0, w: 1, h: 1 });
});

test('sourceRegion covers the same part of the photo, without turns or flips', () => {
  const crop = { x: 0.1, y: 0.25, w: 0.5, h: 0.4 };
  let geo = setAngle(g({ crop }), 6, W, H, crop);
  const region = geo;
  for (const step of [(x) => rotateQuarter(x, 1), (x) => flip(x, 'h'), (x) => rotateQuarter(x, 1), (x) => flip(x, 'v'), (x) => rotateQuarter(x, -1)]) {
    geo = step(geo);
    const back = sourceRegion(geo);
    assert.equal(back.quarter, 0);
    assert.ok(!back.flipH && !back.flipV);
    close(back.angle, region.angle);
    for (const k of ['x', 'y', 'w', 'h']) close(back.crop[k], region.crop[k]);
    // The corners of the crop map to the same photo pixels either way.
    const [ow, oh] = outputSize(geo, W, H);
    const pts = (m, w, h) => [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => apply(invert(m), x, y).map((v) => Math.round(v * 1000))).map(String).sort();
    assert.deepEqual(pts(geometryMatrix(geo, W, H), ow, oh), pts(geometryMatrix(back, W, H), ...outputSize(back, W, H)));
  }
});
