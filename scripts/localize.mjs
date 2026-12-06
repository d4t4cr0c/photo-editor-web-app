// Translates a built copy of the site in place: `node scripts/localize.mjs dist-web-es es`.
// The strings live in locales/<lang>.mjs as [english, translation] pairs per file.
// Fails if any English string is missing from its file, so text changed in the
// source can't silently stay in English in a translated build.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Applies `pairs` to `text`, longest English string first (so a phrase is
 * translated before a shorter string inside it). Returns the result and the
 * English strings that weren't found.
 * @param {string} text
 * @param {[string, string][]} pairs
 */
export function applyPairs(text, pairs) {
  const missing = [];
  for (const [en, tr] of [...pairs].sort((a, b) => b[0].length - a[0].length)) {
    if (!text.includes(en)) missing.push(en);
    else text = text.replaceAll(en, tr);
  }
  return { text, missing };
}

export async function loadLocale(lang) {
  return (await import(pathToFileURL(fileURLToPath(new URL(`../locales/${lang}.mjs`, import.meta.url))).href)).default;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, lang] = process.argv.slice(2);
  if (!dir || !lang) {
    console.error('Usage: node scripts/localize.mjs <built site dir> <lang>');
    process.exit(2);
  }
  const locale = await loadLocale(lang);
  let failed = false;
  for (const [file, pairs] of Object.entries(locale)) {
    const path = join(dir, file);
    const { text, missing } = applyPairs(readFileSync(path, 'utf8'), pairs);
    for (const en of missing) {
      console.error(`${file}: not found: ${JSON.stringify(en)}`);
      failed = true;
    }
    writeFileSync(path, text);
  }
  if (failed) process.exit(1);
  console.log(`Translated ${Object.keys(locale).length} files to ${lang}.`);
}
