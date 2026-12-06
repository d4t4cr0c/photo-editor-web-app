// Presets on the web: the same lists the desktop app keeps in settings.json,
// stored in localStorage under the same keys. No DOM here (storage and the
// confirm prompt are passed in), so it is tested in Node with a fake storage.

import { validPresets, upsertPreset, removePreset, findPreset, cleanName } from '../lib/presets.js';

export const PRESET_KINDS = {
  blur: { key: 'blurPresets', label: 'Blur' },
  manual: { key: 'manualPresets', label: 'Manual Color' },
};

function presetKind(kind) {
  const k = PRESET_KINDS[kind];
  if (!k) throw new Error(`Unknown preset kind: ${kind}`);
  return k;
}

/**
 * @param {{getItem(key: string): string | null, setItem(key: string, value: string): void}} storage
 * @param {(message: string) => boolean | Promise<boolean>} confirm asks before replacing or deleting
 */
export function createPresetStore(storage, confirm) {
  function read(kind) {
    const { key } = presetKind(kind);
    try {
      return validPresets(JSON.parse(storage.getItem(key) ?? '[]'));
    } catch {
      return [];
    }
  }

  function write(kind, list) {
    storage.setItem(presetKind(kind).key, JSON.stringify(list));
  }

  return {
    async list(kind) {
      return read(kind);
    },

    /** Saves (or, after confirming, replaces) a preset; the new list, or null if cancelled. */
    async save(kind, name, values) {
      const { label } = presetKind(kind);
      const clean = cleanName(name);
      if (!clean) throw new Error('A preset needs a name.');
      const presets = read(kind);
      const existing = findPreset(presets, clean);
      if (existing && !(await confirm(`Replace the preset “${existing.name}”? It will be updated with the current ${label} settings.`))) {
        return null;
      }
      const next = validPresets(upsertPreset(presets, existing?.name ?? clean, values));
      write(kind, next);
      return next;
    },

    /** Deletes a preset after confirming; the new list, or null if cancelled. */
    async delete(kind, name) {
      const presets = read(kind);
      const preset = findPreset(presets, cleanName(name));
      if (!preset) return presets;
      if (!(await confirm(`Delete the preset “${preset.name}”?`))) return null;
      const next = removePreset(presets, preset.name);
      write(kind, next);
      return next;
    },
  };
}
