// Named Manual Color presets. Pure helpers (no DOM, no storage) so they can be
// unit tested; the renderer stores the list through the main process.

export const PRESET_NAME_MAX = 60;

/** Trimmed name with collapsed whitespace, or '' if unusable. */
export function cleanName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/\s+/g, ' ').trim().slice(0, PRESET_NAME_MAX);
}

const sameName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

/**
 * Keeps only known settings, as numbers within their slider ranges; anything
 * missing falls back to the default.
 * @param {Record<string, number>} values
 * @param {Record<string, number>} defaults
 * @param {Record<string, {min: number, max: number}>} ranges
 */
export function sanitizeValues(values, defaults, ranges) {
  const out = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const v = Number(values?.[key]);
    if (!Number.isFinite(v)) continue;
    const r = ranges[key];
    out[key] = r ? Math.min(r.max, Math.max(r.min, v)) : v;
  }
  return out;
}

export function findPreset(presets, name) {
  return presets.find((p) => sameName(p.name, name)) ?? null;
}

/** The preset whose values equal `values` exactly, if any. */
export function matchingPreset(presets, values, defaults) {
  return presets.find((p) => Object.keys(defaults).every((k) => (p.values[k] ?? defaults[k]) === values[k])) ?? null;
}

/** Adds or replaces a preset (names compare case-insensitively); keeps the list sorted by name. */
export function upsertPreset(presets, name, values) {
  const clean = cleanName(name);
  if (!clean) throw new Error('A preset needs a name.');
  const rest = presets.filter((p) => !sameName(p.name, clean));
  return [...rest, { name: clean, values: { ...values } }].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  );
}

export function removePreset(presets, name) {
  return presets.filter((p) => !sameName(p.name, name));
}

/** Validates a stored list (from the settings file), dropping anything malformed. */
export function validPresets(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const p of list) {
    const name = cleanName(p?.name);
    if (!name || typeof p.values !== 'object' || p.values === null || findPreset(out, name)) continue;
    const values = {};
    for (const [k, v] of Object.entries(p.values)) if (typeof v === 'number' && Number.isFinite(v)) values[k] = v;
    out.push({ name, values });
  }
  return out;
}
