// Pre- and post-processing for Depth Anything V2 (ONNX) on the web. Pure
// functions, no DOM or ONNX Runtime, so they run under `node --test`.
//
// The model takes ImageNet-normalised RGB as NCHW float32 and outputs relative
// disparity (larger is closer): the contract `prepareDepth()` in depth.js expects.
//
// The input is prepared exactly like the Mac app's Core ML helper
// (native/photo-helper.swift): the photo is drawn into a fixed 518 × 392
// landscape frame, portrait photos turned a quarter turn clockwise, and the
// output is turned back. Then both apps produce the same map (correlation
// 0.999 on test photos). The ONNX model would accept the photo upright at
// its own aspect ratio, but the model judges some scenes differently when it
// sees them upright: in a portrait photo of a person in front of a
// chalkboard, the upright map put the chalkboard almost at the person's depth,
// so it stayed sharp. The frame is also less than half the pixels of 518 on
// the short side, which matters on older phones.

/** Model input frame [width, height], the same as the Core ML model's. */
export const DEPTH_INPUT = Object.freeze([518, 392]);

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/**
 * How to draw a photo of (w, h) into the model's frame: portrait photos are
 * turned a quarter turn clockwise (then stretched to fill it, like landscape ones).
 * @returns {{width: number, height: number, rotate: boolean}}
 */
export function depthInputPlan(w, h) {
  if (!(w > 0 && h > 0)) throw new Error(`Invalid image size ${w}x${h}`);
  const [width, height] = DEPTH_INPUT;
  return { width, height, rotate: h > w };
}

/**
 * RGBA pixels (already drawn into the model's frame) → NCHW float32, scaled
 * to [0, 1] and ImageNet-normalised.
 * @param {Uint8ClampedArray | Uint8Array} rgba
 */
export function toInputTensor(rgba, w, h) {
  const n = w * h;
  if (rgba.length < n * 4) throw new Error('Pixel buffer is smaller than the image');
  const out = new Float32Array(3 * n);
  for (let c = 0; c < 3; c++) {
    const scale = 1 / (255 * STD[c]);
    const offset = MEAN[c] / STD[c];
    const plane = c * n;
    for (let i = 0, p = c; i < n; i++, p += 4) out[plane + i] = rgba[p] * scale - offset;
  }
  return out;
}

/**
 * The model's output as a single-channel map. Accepts [H, W], [1, H, W] or
 * [1, 1, H, W]. The values are copied into a fresh Float32Array (ORT reuses its
 * buffers, and a float16 model may hand back 16-bit values).
 * @returns {{width: number, height: number, data: Float32Array}}
 */
export function outputToMap(data, dims) {
  const d = [...dims];
  while (d.length > 2 && d[0] === 1) d.shift();
  if (d.length !== 2) throw new Error(`Unexpected depth output shape [${dims.join(', ')}]`);
  const [height, width] = d;
  if (data.length !== width * height) throw new Error('Depth output size does not match its shape');
  return { width, height, data: Float32Array.from(data) };
}

/**
 * Turns a map made from a photo rotated a quarter turn clockwise back to the
 * photo's own orientation: the photo's pixel (x, y) is the map's column
 * width − 1 − y, row x (as in the Mac helper).
 * @param {{width: number, height: number, data: Float32Array}} map
 */
export function unrotateMap({ width, height, data }) {
  const ow = height;
  const oh = width;
  const out = new Float32Array(ow * oh);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) out[y * ow + x] = data[x * width + (width - 1 - y)];
  }
  return { width: ow, height: oh, data: out };
}
