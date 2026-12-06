import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitWithinLimits, IOS_CANVAS_AREA } from '../src/lib/limits.js';

const limits = { maxArea: IOS_CANVAS_AREA, maxSide: 8192 };

test('a 12 MP iPhone photo fits as it is', () => {
  assert.deepEqual(fitWithinLimits(4032, 3024, limits), { width: 4032, height: 3024, reduced: false });
  assert.deepEqual(fitWithinLimits(3024, 4032, limits), { width: 3024, height: 4032, reduced: false });
});

test('24 and 48 MP photos are reduced under the canvas area, keeping their shape', () => {
  for (const [w, h] of [[5712, 4284], [8064, 6048], [6048, 8064]]) {
    const r = fitWithinLimits(w, h, limits);
    assert.equal(r.reduced, true);
    assert.ok(r.width * r.height <= IOS_CANVAS_AREA);
    assert.ok(r.width * r.height > IOS_CANVAS_AREA * 0.998, 'as large as allowed');
    assert.ok(Math.abs(r.width / r.height - w / h) < 0.001);
  }
});

test('the GPU texture size caps the long side', () => {
  const r = fitWithinLimits(12000, 1000, { maxArea: Infinity, maxSide: 4096 });
  assert.deepEqual(r, { width: 4096, height: 341, reduced: true });
  assert.deepEqual(fitWithinLimits(100, 100), { width: 100, height: 100, reduced: false });
});
