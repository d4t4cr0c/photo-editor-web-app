// The web platform layer: the same methods the Electron preload exposes as
// `window.electronAPI`, implemented with browser APIs. Methods that only make
// sense on the desktop (menus, Save back, files handed over by other apps) are
// no-ops; `capabilities` tells the renderer which controls to hide.

import { createPresetStore } from './web-presets.js';
import { IOS_CANVAS_AREA } from '../lib/limits.js';

const noop = () => {};

const presets = createPresetStore(localStorage, (message) => window.confirm(message));

// ---------- Opening ----------

let fileInput = null;

/** Shows the file picker (the Photos picker on iPhone). Must be called from a tap or click. */
function pickImage() {
  if (!fileInput) {
    fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.hidden = true;
    document.body.appendChild(fileInput);
  }
  const input = fileInput;
  input.value = '';
  return new Promise((resolve) => {
    const done = (file) => {
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel);
      resolve(file);
    };
    const onChange = () => done(input.files?.[0] ?? null);
    const onCancel = () => done(null);
    input.addEventListener('change', onChange);
    input.addEventListener('cancel', onCancel);
    input.click();
  });
}

// ---------- Depth ----------

/**
 * Runs the depth model in a fresh worker and terminates it afterwards, so its
 * memory is released before the next export.
 * @param {OffscreenCanvas} canvas the working copy of the photo
 * @param {(step: string) => void} [onProgress] called as each part starts:
 *   'gpu', 'download', 'prepare', 'run', 'result'
 */
async function estimateDepth(canvas, onProgress) {
  const bitmap = await createImageBitmap(canvas);
  const worker = new Worker(new URL('../workers/depth-worker.js', import.meta.url), { type: 'module' });
  try {
    const result = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.progress) onProgress?.(data.progress);
        else resolve(data);
      };
      worker.onerror = (e) => reject(new Error(e.message || 'The depth worker failed to start'));
      worker.postMessage({ bitmap }, [bitmap]);
    });
    if (!result.ok) return result;
    console.info(`Depth: ${result.input[0]}×${result.input[1]} model input in ${result.ms} ms (including model load).`, result.gpu);
    const { data } = result;
    // Same shape as the desktop helper's reply: Float32 values as bytes.
    return { ok: true, width: result.width, height: result.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  } finally {
    worker.terminate();
  }
}

// ---------- Export ----------

const shareFiles = (() => {
  try {
    return !!navigator.canShare?.({ files: [new File([new Uint8Array(1)], 'photo.jpg', { type: 'image/jpeg' })] });
  } catch {
    return false;
  }
})();
// On a phone the share sheet is the way to Photos ("Save Image"); on a
// computer a plain download is what people expect.
const preferShare = shareFiles && matchMedia('(pointer: coarse)').matches;

function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function share(file) {
  try {
    await navigator.share({ files: [file] });
    return { ok: true, method: 'share' };
  } catch (err) {
    if (err?.name === 'AbortError') return { ok: false, cancelled: true };
    throw err;
  }
}

/**
 * Hands the finished image to the user: the share sheet on a phone, a download
 * elsewhere. Sharing needs a fresh tap, and encoding a large photo can take
 * long enough that the tap that started it no longer counts; then the result
 * has `needsTap` and a `retry` to call from the next tap.
 * @param {File} file
 */
async function deliverImage(file) {
  if (!preferShare) {
    download(file);
    return { ok: true, method: 'download' };
  }
  try {
    return await share(file);
  } catch (err) {
    if (err?.name === 'NotAllowedError') return { ok: false, needsTap: true, retry: () => share(file) };
    throw err;
  }
}

// ---------- Platform object ----------

export default {
  capabilities: {
    saveBack: false, // no files handed over by other apps
    saveToPhotos: 'share', // Photos is reached through the share sheet, same as Export
    menus: false,
    dragDrop: true,
    depthInput: 'canvas', // estimateDepth takes the working canvas, not PNG bytes
    exportMode: preferShare ? 'share' : 'download',
    maxCanvasArea: IOS_CANVAS_AREA,
  },

  openImage: async () => {
    const file = await pickImage();
    // A File is a Blob: the renderer reads it without copying it into memory first.
    return file ? { ok: true, name: file.name, data: file } : null;
  },
  // The browser decodes what it can (Safari reads HEIC); anything else gets the usual error.
  loadDroppedFile: async (file) => ({ ok: true, name: file.name, data: file }),
  photoDropped: noop,
  estimateDepth,
  deliverImage,

  listPresets: (kind) => presets.list(kind),
  savePreset: (kind, name, values) => presets.save(kind, name, values),
  deletePreset: (kind, name) => presets.delete(kind, name),

  // Desktop only.
  chooseSavePath: async () => null,
  writeImage: async () => {
    throw new Error('Not available on the web');
  },
  saveToPhotos: async () => ({ ok: false, message: 'Use Export to save to Photos.' }),
  saveBack: async () => ({ ok: false, message: 'Not available on the web' }),
  onOpenFile: noop,
  onMenuExport: noop,
  onMenuOpen: noop,
  onMenuSave: noop,
  onMenuSaveToPhotos: noop,
  onMenuZoom: noop,
};
