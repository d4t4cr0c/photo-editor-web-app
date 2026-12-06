// Subject detection with MediaPipe, entirely on-device (models ship with the app).
import {
  FilesetResolver,
  ImageSegmenter,
  InteractiveSegmenterLegacy,
} from '../../node_modules/@mediapipe/tasks-vision/vision_bundle.mjs';
import { resizeMap } from './depth.js';

const WASM_PATH = new URL('../../node_modules/@mediapipe/tasks-vision/wasm', import.meta.url).href;
const MODEL_DIR = new URL('../../assets/models/', import.meta.url).href;

const MODELS = {
  general: 'deeplab_v3.tflite', // 21 classes: people, animals, vehicles, furniture…
  people: 'selfie_multiclass_256x256.tflite', // high-quality person matte
  point: 'magic_touch.tflite', // segments whatever object is under a point
};

// Fraction of the frame DeepLab must label "person" before we run the
// dedicated person model, which has much better hair and edge detail.
const PERSON_AREA_THRESHOLD = 0.01;

// Auto-detect runs on a copy at most this large (long side). The models see
// 256–257 px; MediaPipe then returns one full-size float mask per class, and
// DeepLab has 21 classes: at the 1536 px working size that is ~150 MB of masks
// (plus a copy), enough for Safari to end the tab on a 4 GB iPhone. Detail
// beyond the models' own resolution was only upscaled anyway, and the masks
// are refined against the photo's edges at working resolution afterwards.
const DETECT_MAX = 512;

/** `image` scaled down to fit DETECT_MAX (or `image` itself if it already fits). */
function detectionCopy(image) {
  const scale = DETECT_MAX / Math.max(image.width, image.height);
  if (scale >= 1) return image;
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

let filesetPromise = null;
const taskCache = new Map();

function fileset() {
  filesetPromise ??= FilesetResolver.forVisionTasks(WASM_PATH);
  return filesetPromise;
}

async function createWithFallback(TaskClass, modelFile, extraOptions) {
  const vision = await fileset();
  const modelAssetPath = MODEL_DIR + modelFile;
  try {
    return await TaskClass.createFromOptions(vision, {
      baseOptions: { modelAssetPath, delegate: 'GPU' },
      ...extraOptions,
    });
  } catch (err) {
    console.warn(`GPU delegate unavailable for ${modelFile}, using CPU.`, err);
    return TaskClass.createFromOptions(vision, {
      baseOptions: { modelAssetPath, delegate: 'CPU' },
      ...extraOptions,
    });
  }
}

function getTask(key) {
  if (!taskCache.has(key)) {
    const promise =
      key === 'point'
        ? createWithFallback(InteractiveSegmenterLegacy, MODELS.point, {
            outputConfidenceMasks: true,
            outputCategoryMask: false,
          })
        : createWithFallback(ImageSegmenter, MODELS[key], {
            runningMode: 'IMAGE',
            outputConfidenceMasks: true,
            outputCategoryMask: false,
          });
    promise.catch(() => taskCache.delete(key));
    taskCache.set(key, promise);
  }
  return taskCache.get(key);
}

/**
 * Closes the loaded models, freeing their WebAssembly memory and GPU contexts
 * (each task has its own). The web app calls this before estimating depth,
 * which needs that memory on a phone; the models load again when next used.
 * Call it only when no segmentation is running.
 */
export async function releaseTasks() {
  const tasks = [...taskCache.values()];
  taskCache.clear();
  await Promise.all(tasks.map((p) => p.then((task) => task.close()).catch(() => {})));
}

/** Start loading the runtime and the auto-detect models in the background. */
export function warmUp() {
  getTask('general').catch(() => {});
}

/**
 * Copies confidence masks out of a result (they are only valid inside the
 * callback). With `wanted` (class indices), only those are copied; the rest are null.
 */
function copyMasks(result, wanted = null) {
  return (result.confidenceMasks ?? []).map((m, i) =>
    wanted && !wanted.includes(i) ? null : { width: m.width, height: m.height, data: m.getAsFloat32Array().slice() },
  );
}

function runImageSegmenter(task, image, wanted = null) {
  return new Promise((resolve, reject) => {
    try {
      task.segment(image, (result) => resolve(copyMasks(result, wanted)));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Automatically finds the main subject(s).
 * @param {HTMLCanvasElement} image - working-resolution copy of the photo.
 * @returns {Promise<{mask: Float32Array, found: boolean, people?: Float32Array}>} subject probability
 *   per pixel; `people` is the people-only part when there are people (used to focus depth-aware blur).
 */
export async function detectSubject(image) {
  const general = await getTask('general');
  const labels = general.getLabels().map((l) => l.toLowerCase());
  const bgIndex = Math.max(0, labels.indexOf('background'));
  const personIndex = labels.indexOf('person');
  // Detection runs small; the results are scaled back up to `image`'s size.
  const small = detectionCopy(image);
  const up = (mask) => (small === image ? mask : resizeMap(mask, small.width, small.height, image.width, image.height));
  const masks = await runImageSegmenter(general, small, [bgIndex, personIndex]);
  const n = small.width * small.height;
  assertSize(masks[bgIndex], small);

  // Foreground = 1 - P(background); track how much of it is a person.
  const fg = new Float32Array(n);
  const personProb = personIndex >= 0 ? masks[personIndex].data : null;
  let personPixels = 0;
  let fgPixels = 0;
  for (let i = 0; i < n; i++) {
    fg[i] = 1 - masks[bgIndex].data[i];
    if (fg[i] > 0.5) fgPixels++;
    if (personProb && personProb[i] > 0.5) personPixels++;
  }

  if (personPixels / n < PERSON_AREA_THRESHOLD) {
    return { mask: up(fg), found: fgPixels / n > 0.002 };
  }

  // People in frame: use the person model for them, DeepLab for everything else.
  const people = await getTask('people');
  const personMasks = await runImageSegmenter(people, small, [0]);
  assertSize(personMasks[0], small);
  const personFg = personMasks[0].data; // class 0 is background
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const otherObjects = personProb ? Math.max(0, fg[i] - personProb[i]) : fg[i];
    out[i] = Math.max(1 - personFg[i], otherObjects);
  }
  const personMask = new Float32Array(n);
  for (let i = 0; i < n; i++) personMask[i] = 1 - personFg[i];
  return { mask: up(out), found: true, people: up(personMask) };
}

/**
 * Segments the object under a point.
 * @param {HTMLCanvasElement} image - working-resolution copy of the photo.
 * @param {number} x - normalised [0, 1] x coordinate.
 * @param {number} y - normalised [0, 1] y coordinate.
 */
export async function segmentAtPoint(image, x, y) {
  const task = await getTask('point');
  const masks = await new Promise((resolve, reject) => {
    try {
      task.segment(image, { keypoint: { x, y } }, (result) => resolve(copyMasks(result)));
    } catch (err) {
      reject(err);
    }
  });
  assertSize(masks[0], image);
  // magic_touch returns [background, object]; fall back to the only mask if there is one.
  const objectMask = masks.length > 1 ? masks[1] : masks[0];
  return objectMask.data;
}

function assertSize(mask, image) {
  if (!mask || mask.width !== image.width || mask.height !== image.height) {
    throw new Error(
      `Unexpected mask size ${mask?.width}x${mask?.height} for image ${image.width}x${image.height}`,
    );
  }
}
