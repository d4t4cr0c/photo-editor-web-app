import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depthInputPlan, toInputTensor, outputToMap, unrotateMap, DEPTH_INPUT } from '../src/lib/depth-onnx.js';

test('every photo goes into the Mac model’s 518 × 392 frame; portrait photos are turned', () => {
  assert.deepEqual([...DEPTH_INPUT], [518, 392]);
  assert.deepEqual(depthInputPlan(1536, 1024), { width: 518, height: 392, rotate: false });
  assert.deepEqual(depthInputPlan(864, 1536), { width: 518, height: 392, rotate: true });
  assert.deepEqual(depthInputPlan(1000, 1000), { width: 518, height: 392, rotate: false }); // square: like the Swift helper
  assert.throws(() => depthInputPlan(0, 10));
});

test('a map from a photo turned clockwise is turned back to the photo’s orientation', () => {
  // A 2-wide, 3-tall portrait photo with pixels numbered row by row:
  //   0 1
  //   2 3
  //   4 5
  // turned a quarter turn clockwise becomes 3 wide, 2 tall (top edge on the right):
  //   4 2 0
  //   5 3 1
  const turned = { width: 3, height: 2, data: Float32Array.from([4, 2, 0, 5, 3, 1]) };
  const back = unrotateMap(turned);
  assert.equal(back.width, 2);
  assert.equal(back.height, 3);
  assert.deepEqual([...back.data], [0, 1, 2, 3, 4, 5]);
});

test('pixels become ImageNet-normalised NCHW planes', () => {
  // 2x1 image: a white pixel then a black one (alpha ignored).
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 0]);
  const t = toInputTensor(rgba, 2, 1);
  assert.equal(t.length, 6);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(t[c * 2] - (1 - mean[c]) / std[c]) < 1e-5); // white
    assert.ok(Math.abs(t[c * 2 + 1] - (0 - mean[c]) / std[c]) < 1e-5); // black
  }
  // Channels land in their own planes.
  const red = toInputTensor(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1);
  assert.ok(red[0] > 2 && red[1] < -1.9 && red[2] < -1.7);
  assert.throws(() => toInputTensor(new Uint8ClampedArray(4), 2, 1));
});

test('model output becomes a width × height map in any of its usual shapes', () => {
  const data = Float32Array.from([1, 2, 3, 4, 5, 6]);
  for (const dims of [[2, 3], [1, 2, 3], [1, 1, 2, 3]]) {
    const map = outputToMap(data, dims);
    assert.equal(map.width, 3);
    assert.equal(map.height, 2);
    assert.deepEqual([...map.data], [1, 2, 3, 4, 5, 6]);
    assert.notEqual(map.data, data, 'copied, not ORT’s buffer');
  }
  assert.throws(() => outputToMap(data, [2, 2, 3]));
  assert.throws(() => outputToMap(data, [1, 4, 4]));
});
