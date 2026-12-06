import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apertureTaps, bokehRadius, SHAPES, MAX_TAPS } from '../src/lib/bokeh.js';

test('aperture taps fill each shape evenly and stay centred', () => {
  for (const shape of SHAPES) {
    const { taps, spacing } = apertureTaps(shape);
    assert.ok(taps.length >= 150 && taps.length <= MAX_TAPS, `${shape}: ${taps.length} taps`);
    assert.ok(spacing > 0.05 && spacing < 0.2);
    // Centroid at the origin: bokeh isn't shifted.
    const cx = taps.reduce((s, t) => s + t[0], 0) / taps.length;
    const cy = taps.reduce((s, t) => s + t[1], 0) / taps.length;
    assert.ok(Math.hypot(cx, cy) < 0.02, `${shape} centroid ${cx},${cy}`);
    // Every tap within the unit circumradius, and the shape reaches its edge.
    const radii = taps.map(([x, y]) => Math.hypot(x, y));
    assert.ok(Math.max(...radii) <= 1 + 1e-9 && Math.max(...radii) > 0.85);
    // Even coverage: each quadrant holds about a quarter of the taps.
    const quads = [0, 0, 0, 0];
    for (const [x, y] of taps) quads[(x >= 0 ? 0 : 1) + (y >= 0 ? 0 : 2)]++;
    for (const q of quads) assert.ok(Math.abs(q / taps.length - 0.25) < 0.06, `${shape} quadrants ${quads}`);
  }
});

test('the hexagon is a hexagon: its inradius is √3/2 of its circumradius', () => {
  const { taps } = apertureTaps('hexagon');
  const circle = apertureTaps('circle').taps;
  // A circle reaches ~1 in every direction; a hexagon only reaches ~0.87 between its corners.
  const reach = (pts, angle) =>
    Math.max(...pts.map(([x, y]) => x * Math.cos(angle) + y * Math.sin(angle)));
  const hexReaches = Array.from({ length: 36 }, (_, i) => reach(taps, (i * Math.PI) / 18));
  const circleReaches = Array.from({ length: 36 }, (_, i) => reach(circle, (i * Math.PI) / 18));
  // True hexagon: min/max reach = 0.866; the lattice rounds the corner tips a little.
  const hexRatio = Math.min(...hexReaches) / Math.max(...hexReaches);
  const circleRatio = Math.min(...circleReaches) / Math.max(...circleReaches);
  assert.ok(hexRatio < 0.94, `hexagon ratio ${hexRatio}`);
  assert.ok(circleRatio > 0.97, `circle ratio ${circleRatio}`);
  assert.ok(Math.max(...hexReaches) > 0.95, "hexagon corners reach the edge");
});

test('bokeh radius scales with strength and image size', () => {
  assert.equal(bokehRadius(0, 4000, 3000), 0);
  assert.equal(bokehRadius(100, 4000, 3000), 200);
  assert.equal(bokehRadius(50, 2000, 1000), 50);
});
