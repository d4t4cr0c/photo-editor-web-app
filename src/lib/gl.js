// GPU film renderer (WebGL2): applies the colour LUT (as a 3D texture, so the
// hardware does the trilinear interpolation), halation and grain in one pass.
// Mirrors the JS fallback in film.js / render.js.

import { GRAIN_SIGMA, GRAIN_CHROMA, MANUAL_CURVE_SIZE, LOCAL_TONE_STOPS, CLARITY_GAIN, CLARITY_DETAIL_LIMIT } from './film.js';
import { asCanvasSource } from './bokeh.js';

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;

uniform sampler2D uImage;
uniform sampler3D uLut;
uniform sampler2D uGlow;
uniform sampler2D uCurve;    // manual tone curve, MANUAL_CURVE_SIZE x 1
uniform bool uManual;        // any manual adjustment active
uniform vec3 uPreGain;       // manual exposure x white balance, linear light
uniform float uRolloff;      // highlight shoulder amount for positive exposure
uniform float uSat;          // manual saturation multiplier
uniform float uVib;          // manual vibrance (-1..1)
uniform bool uLocal;         // local highlights / shadows active
uniform sampler2D uLocalTex; // base-layer coefficients (A, B), reduced resolution
uniform float uShadows;      // -1..1
uniform float uHighlights;   // -1..1
uniform float uClarity;      // -1..1
uniform float uLutSize;
uniform float uHalation;
uniform float uGrainSigma;   // display-space std dev (0 = off)
uniform float uGrainCell;    // grain lattice spacing in pixels
uniform float uChromaMix;
uniform uint uSeed;
uniform vec2 uSize;

in vec2 vUv;
out vec4 outColor;

// Same hash as hash3() in film.js.
uint hash3(uint x, uint y, uint s) {
  uint h = (x * 0x27d4eb2du) ^ (y * 0x165667b1u) ^ (s * 0x9e3779b9u);
  h = (h ^ (h >> 15u)) * 0x85ebca6bu;
  h = (h ^ (h >> 13u)) * 0xc2b2ae35u;
  return h ^ (h >> 16u);
}

vec2 latticeGauss(uvec2 p) {
  float u1 = (float(hash3(p.x, p.y, uSeed) >> 8u) + 0.5) / 16777216.0;
  float u2 = float(hash3(p.x, p.y, uSeed ^ 0x68bc21ebu) >> 8u) / 16777216.0;
  float r = sqrt(-2.0 * log(u1));
  return r * vec2(cos(6.28318530718 * u2), sin(6.28318530718 * u2));
}

vec3 toLinear(vec3 v) {
  return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));
}
vec3 toSrgb(vec3 v) {
  v = clamp(v, 0.0, 1.0);
  return mix(v * 12.92, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, v));
}

// Same as shoulder() in film.js.
vec3 shoulder(vec3 v, float amount) {
  vec3 clipped = clamp(v, 0.0, 1.0);
  if (amount <= 0.0) return clipped;
  const float k = 0.75;
  vec3 soft = k + (1.0 - k) * (1.0 - exp(-(v - k) / (1.0 - k)));
  return mix(clipped, mix(clipped, soft, step(k, v)), amount);
}

vec3 linearToOklab(vec3 c) {
  vec3 lms = vec3(
    0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b,
    0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b,
    0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b);
  lms = sign(lms) * pow(abs(lms), vec3(1.0 / 3.0));
  return vec3(
    0.2104542553 * lms.x + 0.7936177850 * lms.y - 0.0040720468 * lms.z,
    1.9779984951 * lms.x - 2.4285922050 * lms.y + 0.4505937099 * lms.z,
    0.0259040371 * lms.x + 0.7827717662 * lms.y - 0.8086757660 * lms.z);
}
vec3 oklabToLinear(vec3 L) {
  vec3 lms = vec3(
    L.x + 0.3963377774 * L.y + 0.2158037573 * L.z,
    L.x - 0.1055613458 * L.y - 0.0638541728 * L.z,
    L.x - 0.0894841775 * L.y - 1.2914855480 * L.z);
  lms = lms * lms * lms;
  return vec3(
    4.0767416621 * lms.x - 3.3077115913 * lms.y + 0.2309699292 * lms.z,
    -1.2684380046 * lms.x + 2.6097574011 * lms.y - 0.3413193965 * lms.z,
    -0.0041960863 * lms.x - 0.7034186147 * lms.y + 1.7076147010 * lms.z);
}

float curveAt(float v) {
  float x = clamp(v, 0.0, 1.0) * float(${MANUAL_CURVE_SIZE - 1});
  int i = min(int(floor(x)), ${MANUAL_CURVE_SIZE - 2});
  float a = texelFetch(uCurve, ivec2(i, 0), 0).r;
  float b = texelFetch(uCurve, ivec2(i + 1, 0), 0).r;
  return mix(a, b, x - float(i));
}

void main() {
  vec3 c = texture(uImage, vUv).rgb;

  // Manual, before the look: exposure and white balance change the light the film sees.
  if (uManual) c = toSrgb(shoulder(toLinear(c) * uPreGain, uRolloff));

  vec3 coord = c * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize;
  vec3 g = texture(uLut, coord).rgb;

  // Manual, after the look: local highlights / shadows (same as localTonePixel in film.js).
  if (uLocal) {
    vec3 lin = toLinear(g);
    vec2 ab = texture(uLocalTex, vUv).rg;
    float own = log2(dot(lin, vec3(0.2126729, 0.7151522, 0.072175)) + 1.0 / 1024.0);
    float base = ab.x * own + ab.y;
    float t = clamp((base + 10.0) / 10.0, 0.0, 1.0);
    float ownT = clamp((own + 10.0) / 10.0, 0.0, 1.0);
    float wS = smoothstep(0.0, 0.25, t) * (1.0 - smoothstep(0.5, 0.8, t));
    float protectWhite = 1.0 - smoothstep(0.975, 1.0, ownT);
    float wH = smoothstep(0.7, 0.93, t) * (1.0 - smoothstep(0.975, 1.0, t)) * protectWhite;
    float wM = smoothstep(0.25, 0.55, t) * (1.0 - smoothstep(0.85, 0.98, t)) * protectWhite;
    float detail = clamp(own - base, -${CLARITY_DETAIL_LIMIT.toFixed(3)}, ${CLARITY_DETAIL_LIMIT.toFixed(3)});
    float stops = ${LOCAL_TONE_STOPS.toFixed(3)} * (uShadows * wS + uHighlights * wH)
                + uClarity * ${CLARITY_GAIN.toFixed(3)} * detail * wM;
    g = toSrgb(lin * exp2(stops));
  }

  // Then the global tone curve, then saturation / vibrance in OKLab.
  if (uManual) {
    g = vec3(curveAt(g.r), curveAt(g.g), curveAt(g.b));
    if (uSat != 1.0 || uVib != 0.0) {
      vec3 lab = linearToOklab(toLinear(g));
      float C = length(lab.yz);
      float k = max(0.0, uSat * (1.0 + uVib * (1.0 - smoothstep(0.02, 0.18, C))));
      g = toSrgb(oklabToLinear(vec3(lab.x, lab.yz * k)));
    }
  }

  if (uHalation > 0.0) {
    vec3 glow = clamp(texture(uGlow, vUv).rgb * uHalation, 0.0, 1.0);
    g = 1.0 - (1.0 - g) * (1.0 - glow); // screen blend
  }

  if (uGrainSigma > 0.0) {
    // Pixel coordinates from the top-left, like the JS fallback.
    vec2 px = vec2(floor(gl_FragCoord.x), uSize.y - 1.0 - floor(gl_FragCoord.y));
    vec2 gp = px / uGrainCell;
    vec2 i0 = floor(gp);
    vec2 f = gp - i0;
    uvec2 p = uvec2(i0);
    vec2 n = mix(
      mix(latticeGauss(p), latticeGauss(p + uvec2(1u, 0u)), f.x),
      mix(latticeGauss(p + uvec2(0u, 1u)), latticeGauss(p + uvec2(1u, 1u)), f.x),
      f.y);
    vec2 v = (1.0 - f) * (1.0 - f) + f * f;
    n /= sqrt(v.x * v.y); // restore unit variance after interpolation

    float L = dot(g, vec3(0.2126, 0.7152, 0.0722));
    float w = smoothstep(0.0, 0.08, L) * (0.3 + 0.7 * 4.0 * L * (1.0 - L));
    float a = n.x * uGrainSigma * w;
    float cn = n.y * uGrainSigma * w * uChromaMix;
    g += vec3(a + cn, a - 0.5 * cn, a - cn);
  }

  outColor = vec4(clamp(g, 0.0, 1.0), 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

export class FilmGL {
  /** Returns a renderer, or null if WebGL2 isn't available. */
  static create() {
    try {
      return new FilmGL();
    } catch (err) {
      console.warn('WebGL2 film renderer unavailable, using the CPU fallback.', err);
      return null;
    }
  }

  constructor() {
    this.canvas = new OffscreenCanvas(1, 1);
    const gl = this.canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('No WebGL2 context');
    this.gl = gl;
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);

    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.bindAttribLocation(program, 0, 'aPos');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    gl.useProgram(program);
    this.u = {};
    for (const name of ['uImage', 'uLut', 'uGlow', 'uCurve', 'uManual', 'uPreGain', 'uRolloff', 'uSat', 'uVib', 'uLocal', 'uLocalTex', 'uShadows', 'uHighlights', 'uClarity', 'uLutSize', 'uHalation', 'uGrainSigma', 'uGrainCell', 'uChromaMix', 'uSeed', 'uSize']) {
      this.u[name] = gl.getUniformLocation(program, name);
    }
    gl.uniform1i(this.u.uImage, 0);
    gl.uniform1i(this.u.uLut, 1);
    gl.uniform1i(this.u.uGlow, 2);
    gl.uniform1i(this.u.uCurve, 3);
    gl.uniform1i(this.u.uLocalTex, 4);

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.imageTex = this.makeTexture(gl.TEXTURE_2D, gl.LINEAR);
    this.lutTex = this.makeTexture(gl.TEXTURE_3D, gl.LINEAR);
    this.glowTex = this.makeTexture(gl.TEXTURE_2D, gl.LINEAR);
    this.curveTex = this.makeTexture(gl.TEXTURE_2D, gl.NEAREST);
    this.lastLut = null;
    this.lastCurve = null;
    this.localTex = this.makeTexture(gl.TEXTURE_2D, gl.LINEAR);
    this.lastLocal = null;

    // A 1x1 black glow so the sampler is always valid.
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.glowTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  }

  makeTexture(target, filter) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(target, tex);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return tex;
  }

  canRender(w, h) {
    return w <= this.maxSize && h <= this.maxSize && !this.gl.isContextLost();
  }

  /**
   * @param {CanvasImageSource & {width: number, height: number}} source base image
   * @param {{lut: {size: number, data: Float32Array}, glow?: CanvasImageSource|null,
   *          halation: number, grainAmount: number, grain: {cell: number, scale: number, seed: number},
   *          mono: boolean, manual?: {pre: {gains: number[], rolloff: number}, curve: Float32Array,
   *          saturation: number, vibrance: number}|null}} opts
   * @returns {OffscreenCanvas} the shared GL canvas; draw or copy it before the next render.
   */
  render(source, { lut, glow, halation, grainAmount, grain, mono, manual }) {
    const gl = this.gl;
    const w = source.width;
    const h = source.height;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, asCanvasSource(source));

    if (lut !== this.lastLut) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
      this.lastLut = lut;
    }

    if (glow && halation > 0) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.glowTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, glow);
    }

    gl.uniform1i(this.u.uManual, manual ? 1 : 0);
    if (manual) {
      if (manual.curve !== this.lastCurve) {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, manual.curve.length, 1, 0, gl.RED, gl.FLOAT, manual.curve);
        this.lastCurve = manual.curve;
      }
      gl.uniform3f(this.u.uPreGain, ...manual.pre.gains);
      gl.uniform1f(this.u.uRolloff, manual.pre.rolloff);
      gl.uniform1f(this.u.uSat, 1 + manual.saturation / 100);
      gl.uniform1f(this.u.uVib, manual.vibrance / 100);
    }
    const s = manual?.settings;
    const local = manual?.local && (s.shadows || s.highlights || s.clarity) ? manual.local : null;
    gl.uniform1i(this.u.uLocal, local ? 1 : 0);
    if (local) {
      if (local !== this.lastLocal) {
        // Interleave A/B and flip rows (row 0 is the top of the photo; GL's v = 0 is the bottom).
        const data = new Float32Array(local.w * local.h * 2);
        for (let y = 0; y < local.h; y++) {
          const src = y * local.w;
          const dst = (local.h - 1 - y) * local.w;
          for (let x = 0; x < local.w; x++) {
            data[2 * (dst + x)] = local.A[src + x];
            data[2 * (dst + x) + 1] = local.B[src + x];
          }
        }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.localTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, local.w, local.h, 0, gl.RG, gl.FLOAT, data);
        this.lastLocal = local;
      }
      gl.uniform1f(this.u.uShadows, manual.settings.shadows / 100);
      gl.uniform1f(this.u.uHighlights, manual.settings.highlights / 100);
      gl.uniform1f(this.u.uClarity, (manual.settings.clarity ?? 0) / 100);
    }
    gl.uniform1f(this.u.uLutSize, lut.size);
    gl.uniform1f(this.u.uHalation, glow ? halation : 0);
    gl.uniform1f(this.u.uGrainSigma, grainAmount > 0 ? GRAIN_SIGMA * grainAmount * grain.scale : 0);
    gl.uniform1f(this.u.uGrainCell, grain.cell);
    gl.uniform1f(this.u.uChromaMix, mono ? 0 : GRAIN_CHROMA);
    gl.uniform1ui(this.u.uSeed, grain.seed >>> 0);
    gl.uniform2f(this.u.uSize, w, h);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}
