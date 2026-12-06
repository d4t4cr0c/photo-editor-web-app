import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, sanitizeValues, findPreset, matchingPreset, upsertPreset, removePreset, validPresets } from '../src/lib/presets.js';

const DEFAULTS = { exposure: 0, contrast: 0, clarity: 0 };
const RANGES = { exposure: { min: -2, max: 2 }, contrast: { min: -100, max: 100 }, clarity: { min: -100, max: 100 } };

test('names are trimmed, collapsed and length-limited', () => {
  assert.equal(cleanName('  Warm   evening '), 'Warm evening');
  assert.equal(cleanName(''), '');
  assert.equal(cleanName(42), '');
  assert.equal(cleanName('x'.repeat(100)).length, 60);
});

test('values are clamped to slider ranges and unknown keys are dropped', () => {
  const v = sanitizeValues({ exposure: 5, contrast: '30', clarity: 'nope', junk: 1 }, DEFAULTS, RANGES);
  assert.deepEqual(v, { exposure: 2, contrast: 30, clarity: 0 });
});

test('saving adds, replaces by name (case-insensitively) and keeps the list sorted', () => {
  let list = upsertPreset([], 'Warm', { exposure: 0.5, contrast: 0, clarity: 0 });
  list = upsertPreset(list, 'Crisp', { exposure: 0, contrast: 20, clarity: 30 });
  list = upsertPreset(list, 'warm', { exposure: 1, contrast: 0, clarity: 0 });
  assert.deepEqual(list.map((p) => p.name), ['Crisp', 'warm']);
  assert.equal(findPreset(list, 'WARM').values.exposure, 1);
  assert.throws(() => upsertPreset(list, '   ', DEFAULTS));
});

test('the preset matching the current sliders is found (and only an exact match)', () => {
  const list = upsertPreset([], 'Crisp', { exposure: 0, contrast: 20, clarity: 30 });
  assert.equal(matchingPreset(list, { exposure: 0, contrast: 20, clarity: 30 }, DEFAULTS).name, 'Crisp');
  assert.equal(matchingPreset(list, { exposure: 0, contrast: 21, clarity: 30 }, DEFAULTS), null);
  // A preset saved before a slider existed matches with that slider at its default.
  const old = [{ name: 'Old', values: { exposure: 0.5 } }];
  assert.equal(matchingPreset(old, { exposure: 0.5, contrast: 0, clarity: 0 }, DEFAULTS).name, 'Old');
});

test('deleting removes only that preset; malformed stored data is ignored', () => {
  const list = upsertPreset(upsertPreset([], 'A', DEFAULTS), 'B', DEFAULTS);
  assert.deepEqual(removePreset(list, 'a').map((p) => p.name), ['B']);
  const stored = [{ name: 'Good', values: { contrast: 10, bad: 'x' } }, { name: '', values: {} }, { nope: 1 }, { name: 'good', values: {} }, null];
  assert.deepEqual(validPresets(stored), [{ name: 'Good', values: { contrast: 10 } }]);
  assert.deepEqual(validPresets('garbage'), []);
});
