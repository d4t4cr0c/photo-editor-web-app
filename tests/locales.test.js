import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyPairs, loadLocale } from '../scripts/localize.mjs';

const root = new URL('../', import.meta.url);
const langs = readdirSync(new URL('locales/', root)).filter((f) => f.endsWith('.mjs')).map((f) => f.replace('.mjs', ''));

for (const lang of langs) {
  test(`${lang}: every English string is still in its source file`, async () => {
    const locale = await loadLocale(lang);
    for (const [file, pairs] of Object.entries(locale)) {
      const { missing } = applyPairs(readFileSync(new URL(file, root), 'utf8'), pairs);
      assert.deepEqual(missing, [], `${file} no longer contains these strings; update locales/${lang}.mjs`);
    }
  });

  test(`${lang}: translated JavaScript still parses`, async () => {
    const locale = await loadLocale(lang);
    for (const [file, pairs] of Object.entries(locale)) {
      if (!file.endsWith('.js')) continue;
      const { text } = applyPairs(readFileSync(new URL(file, root), 'utf8'), pairs);
      // Checked as a module by Node itself (syntax only, nothing runs).
      const dir = mkdtempSync(join(tmpdir(), 'locale-'));
      try {
        const path = join(dir, 'check.mjs');
        writeFileSync(path, text);
        assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' }), `${file} doesn't parse after translation`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
}

test('applyPairs translates longer phrases before shorter ones inside them', () => {
  const { text, missing } = applyPairs('Blur background. Blur', [
    ['Blur', 'Desenfoque'],
    ['Blur background', 'Desenfocar fondo'],
  ]);
  assert.equal(text, 'Desenfocar fondo. Desenfoque');
  assert.deepEqual(missing, []);
});

test('applyPairs reports strings it cannot find', () => {
  assert.deepEqual(applyPairs('Hello', [['Bye', 'Adiós']]).missing, ['Bye']);
});
