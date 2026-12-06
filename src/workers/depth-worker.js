// Depth estimation on the web: Depth Anything V2 Small (fp16 ONNX) on WebGPU
// through ONNX Runtime Web, off the main thread so the editor stays responsive.
// The page creates this worker for one estimate and terminates it afterwards,
// so the model's weights and activations are released before an export.
//
// Message in:  { bitmap: ImageBitmap }  (transferred)
// Messages out: { progress: step } as it goes (see STEPS), then
//               { ok: true, width, height, data: Float32Array, input: [w, h], ms, gpu }
//               or { ok: false, message }

import * as ort from '../../node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs';
import { depthInputPlan, toInputTensor, outputToMap, unrotateMap } from '../lib/depth-onnx.js';

const MODEL_URL = new URL('../../assets/models/depth-anything-v2-small-fp16.onnx', import.meta.url).href;

// ORT still loads its small WASM runtime to drive the GPU; it ships next to the
// JS. One thread: no SharedArrayBuffer, so no cross-origin isolation headers.
ort.env.wasm.wasmPaths = new URL('../../node_modules/onnxruntime-web/dist/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
// ORT warns that it keeps shape-only ops on the CPU (expected, and cheap). Set
// 'verbose' when checking which operators WebGPU doesn't cover on a device.
ort.env.logLevel = 'error';

// The parts of an estimate ('gpu', 'download', 'prepare', 'run', 'result') are
// reported as they start, so the page can tell which one was running if the
// browser ends it (see DEPTH_STEPS in renderer.js).
const progress = (step) => self.postMessage({ progress: step });

/** What the GPU offers, for the console and crash reports. */
function describeAdapter(adapter) {
  const info = adapter.info ?? {};
  return {
    vendor: info.vendor || '',
    architecture: info.architecture || '',
    shaderF16: adapter.features.has('shader-f16'),
    maxBufferSize: adapter.limits.maxBufferSize,
    maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
  };
}

async function createSession() {
  progress('gpu');
  if (!navigator.gpu) throw new Error('WebGPU isn’t available in this browser');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter is available');
  const gpu = describeAdapter(adapter);
  // Without 16-bit floats on the GPU, ORT would run this fp16 model's layers on
  // the CPU instead: far slower and several times the memory. Better to say so.
  if (!gpu.shaderF16) throw new Error('This GPU doesn’t support 16-bit floats in WebGPU');

  progress('download');
  // Fetched here rather than by ORT, so the download and the GPU setup are
  // reported separately and this copy can be dropped as soon as ORT has its own.
  let bytes = new Uint8Array(await (await fetch(MODEL_URL)).arrayBuffer());

  progress('prepare');
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['webgpu'],
    graphOptimizationLevel: 'all',
    // No CPU-side arena or pre-planned buffers: this session runs once, and the
    // memory they'd reserve matters more on a phone than their speed-up.
    enableCpuMemArena: false,
    enableMemPattern: false,
  });
  bytes = null;
  return { session, gpu };
}

/** The input tensor, in whatever float type the model declares (fp32 unless the export kept fp16 I/O). */
function makeInput(s, data, w, h) {
  const meta = s.inputMetadata?.[0];
  if (meta?.type === 'float16') {
    if (typeof Float16Array === 'undefined') throw new Error('This browser can’t create float16 tensors');
    return new ort.Tensor('float16', Float16Array.from(data), [1, 3, h, w]);
  }
  return new ort.Tensor('float32', data, [1, 3, h, w]);
}

self.onmessage = async ({ data: msg }) => {
  const { bitmap } = msg;
  try {
    const started = performance.now();
    // Drawn into the model's landscape frame like the Mac app (see depth-onnx.js).
    const { width: w, height: h, rotate } = depthInputPlan(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    if (rotate) {
      // A quarter turn clockwise: the photo's top edge becomes the frame's right edge.
      ctx.translate(w, 0);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(bitmap, 0, 0, h, w);
    } else {
      ctx.drawImage(bitmap, 0, 0, w, h);
    }
    bitmap.close();
    const pixels = ctx.getImageData(0, 0, w, h).data;

    const { session: s, gpu } = await createSession();
    progress('run');
    const feeds = { [s.inputNames[0]]: makeInput(s, toInputTensor(pixels, w, h), w, h) };
    const results = await s.run(feeds);
    progress('result');
    const output = results[s.outputNames[0]];
    const modelMap = outputToMap(await output.getData(), output.dims);
    output.dispose?.();
    await s.release(); // the GPU buffers go now, not when the worker is terminated
    const map = rotate ? unrotateMap(modelMap) : modelMap;
    self.postMessage(
      { ok: true, width: map.width, height: map.height, data: map.data, input: [w, h], ms: Math.round(performance.now() - started), gpu },
      [map.data.buffer],
    );
  } catch (err) {
    bitmap?.close?.();
    console.error(err);
    self.postMessage({ ok: false, message: err?.message ?? String(err) });
  }
};
