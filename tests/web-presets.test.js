import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPresetStore } from '../src/platform/web-presets.js';

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    data,
  };
}

test('presets start empty and survive a new store on the same storage (a reload)', async () => {
  const storage = fakeStorage();
  const store = createPresetStore(storage, () => true);
  assert.deepEqual(await store.list('manual'), []);
  await store.save('manual', '  Warm  ', { exposure: 0.5 });
  const reloaded = createPresetStore(storage, () => true);
  assert.deepEqual(await reloaded.list('manual'), [{ name: 'Warm', values: { exposure: 0.5 } }]);
  // Same keys as the desktop app's settings file.
  assert.ok(storage.data.has('manualPresets'));
  assert.deepEqual(await store.list('blur'), []);
});

test('replacing an existing name asks first; declining keeps the old values', async () => {
  const storage = fakeStorage();
  const asked = [];
  let answer = false;
  const store = createPresetStore(storage, (msg) => (asked.push(msg), answer));
  await store.save('blur', 'Soft', { softness: 10 });
  assert.equal(asked.length, 0);
  assert.equal(await store.save('blur', 'soft', { softness: 90 }), null);
  assert.match(asked[0], /Replace the preset “Soft”/);
  assert.equal((await store.list('blur'))[0].values.softness, 10);
  answer = true;
  const list = await store.save('blur', 'SOFT', { softness: 90 });
  assert.deepEqual(list, [{ name: 'Soft', values: { softness: 90 } }]);
});

test('deleting asks first; unknown names and kinds are handled', async () => {
  let answer = false;
  const store = createPresetStore(fakeStorage(), async () => answer);
  await store.save('manual', 'A', { contrast: 1 });
  await store.save('manual', 'B', { contrast: 2 });
  assert.equal(await store.delete('manual', 'a'), null);
  answer = true;
  assert.deepEqual((await store.delete('manual', 'a')).map((p) => p.name), ['B']);
  assert.deepEqual((await store.delete('manual', 'zzz')).map((p) => p.name), ['B']);
  await assert.rejects(store.list('nope'), /Unknown preset kind/);
  await assert.rejects(store.save('manual', '   ', {}), /needs a name/);
});

test('corrupt or malformed stored data is ignored', async () => {
  const store = createPresetStore(fakeStorage({ manualPresets: '{not json', blurPresets: JSON.stringify([{ name: 'Ok', values: { a: 1, b: 'x' } }, { bad: 1 }]) }), () => true);
  assert.deepEqual(await store.list('manual'), []);
  assert.deepEqual(await store.list('blur'), [{ name: 'Ok', values: { a: 1 } }]);
});
