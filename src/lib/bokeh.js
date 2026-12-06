// Lens blur: background blur shaped like a real aperture (disc or hexagon),
// so out-of-focus highlights become bokeh shapes instead of soft Gaussian blobs.
//
// GPU pipeline (WebGL2 + float render targets), at half resolution:
//   1. prep:    linear light, clipped highlights boosted (a JPEG's "white" street
//               light is really far brighter than its surroundings), multiplied
//               by the background weight (1 - subject matte), mipmapped.
//   2. gather:  each pixel averages ~200 taps laid out on a lattice inside the
//               aperture shape, read from the mip level matching the tap spacing
//               so the shape fills solidly instead of looking dotted.
//               Normalising by the summed weight keeps the subject out of the
//               background (no halo).
//   3. composite at full resolution, in linear light: sharp subject over bokeh.

// ---------- Aperture sampling (pure, unit tested) ----------

export const SHAPES = ['circle', 'hexagon'];
export const MAX_TAPS = 224;
const TARGET_TAPS = 200;
const HEX_ROTATION = (12 * Math.PI) / 180; // aperture blades rarely line up with the frame

function insideShape(shape, x, y) {
  if (shape === 'hexagon') {
    // Regular hexagon with circumradius 1, rotated slightly.
    const c = Math.cos(-HEX_ROTATION);
    const s = Math.sin(-HEX_ROTATION);
    const rx = Math.abs(x * c - y * s);
    const ry = Math.abs(x * s + y * c);
    return ry <= Math.sqrt(3) / 2 + 1e-9 && Math.sqrt(3) * rx + ry <= Math.sqrt(3) + 1e-9;
  }
  return x * x + y * y <= 1 + 1e-9;
}

function latticeTaps(shape, d, scale) {
  const taps = [];
  const rowH = (d * Math.sqrt(3)) / 2;
  for (let j = -Math.ceil(1 / rowH); j <= Math.ceil(1 / rowH); j++) {
    const y = j * rowH;
    const offset = (Math.abs(j) % 2) * (d / 2);
    for (let i = -Math.ceil(1 / d) - 1; i <= Math.ceil(1 / d) + 1; i++) {
      const x = i * d + offset;
      if (insideShape(shape, x / scale, y / scale)) taps.push([x, y]);
    }
  }
  return taps;
}

/** Points along the outline (scaled), about `d` apart, so edges and corners are crisp. */
function outlineTaps(shape, d, scale) {
  const taps = [];
  if (shape === 'hexagon') {
    const corners = Array.from({ length: 6 }, (_, k) => {
      const a = HEX_ROTATION + (k * Math.PI) / 3;
      return [scale * Math.cos(a), scale * Math.sin(a)];
    });
    for (let k = 0; k < 6; k++) {
      const [x0, y0] = corners[k];
      const [x1, y1] = corners[(k + 1) % 6];
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / d));
      for (let i = 0; i < n; i++) taps.push([x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
    }
  } else {
    const n = Math.max(6, Math.round((2 * Math.PI * scale) / d));
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      taps.push([scale * Math.cos(a), scale * Math.sin(a)]);
    }
  }
  return taps;
}

function shapeTaps(shape, d) {
  // Interior lattice kept half a cell away from the edge, plus an outline ring a
  // quarter cell inside it: density stays even and the outline is exact.
  return [...latticeTaps(shape, d, 1 - 0.75 * d), ...outlineTaps(shape, d, 1 - 0.25 * d)];
}

/**
 * Tap offsets filling the aperture (unit radius): a hexagonal lattice inside
 * plus a ring tracing the outline, and the tap spacing (as a fraction of the
 * radius). Each tap reads a pre-filtered texel about the size of its cell.
 * @returns {{taps: Array<[number, number]>, spacing: number}}
 */
export function apertureTaps(shape, target = TARGET_TAPS) {
  let lo = 0.02;
  let hi = 1;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (shapeTaps(shape, mid).length > target) lo = mid;
    else hi = mid;
  }
  let taps = shapeTaps(shape, hi);
  if (taps.length > MAX_TAPS) taps = taps.slice(0, MAX_TAPS);
  return { taps, spacing: hi };
}

/** Bokeh radius in output pixels for a 0–100 strength (about 5% of the long side at 100). */
export function bokehRadius(strength, w, h) {
  return (strength / 100) * Math.max(w, h) * 0.05;
}

// ---------- GPU renderer ----------

/**
 * WebGL ignores UNPACK_FLIP_Y_WEBGL for ImageBitmap sources, which would upload
 * them upside down relative to canvases. Always hand WebGL a canvas.
 */
export function asCanvasSource(source) {
  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    const c = new OffscreenCanvas(source.width, source.height);
    c.getContext('2d').drawImage(source, 0, 0);
    return c;
  }
  return source;
}

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const COMMON = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
vec3 toLinear(vec3 v) {
  return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));
}
vec3 toSrgb(vec3 v) {
  v = clamp(v, 0.0, 1.0);
  return mix(v * 12.92, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, v));
}
`;

const PREP = `${COMMON}
uniform sampler2D uSrc;
uniform sampler2D uMatte;
uniform float uBoost;
void main() {
  vec3 c = toLinear(texture(uSrc, vUv).rgb);
  float w = 1.0 - texture(uMatte, vUv).a;
  // Clipped highlights stand in for light far brighter than "white".
  float t = smoothstep(0.85, 1.0, max(c.r, max(c.g, c.b)));
  c *= 1.0 + uBoost * t * t;
  outColor = vec4(c * w, w);
}`;

const GATHER = `${COMMON}
uniform sampler2D uPrep;
uniform vec4 uTaps[${MAX_TAPS / 2}];
uniform int uTapCount;
uniform vec2 uRadius; // in UV units
uniform float uLod;
void main() {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < ${MAX_TAPS / 2}; i++) {
    if (2 * i >= uTapCount) break;
    vec4 t = uTaps[i];
    sum += textureLod(uPrep, vUv + t.xy * uRadius, uLod);
    if (2 * i + 1 < uTapCount) sum += textureLod(uPrep, vUv + t.zw * uRadius, uLod);
  }
  // rgb: background-only average; a: how much background was in the aperture.
  outColor = vec4(sum.rgb / max(sum.a, 1e-5), sum.a / float(uTapCount));
}`;

const COMPOSITE = `${COMMON}
uniform sampler2D uSrc;
uniform sampler2D uMatte;
uniform sampler2D uBokeh;
void main() {
  vec3 sharp = toLinear(texture(uSrc, vUv).rgb);
  float m = texture(uMatte, vUv).a;
  vec4 b = texture(uBokeh, vUv);
  // Deep inside the subject there is no background to average; fall back to the sharp pixel.
  vec3 bokeh = mix(sharp, b.rgb, smoothstep(0.0, 0.12, b.a));
  outColor = vec4(toSrgb(mix(bokeh, sharp, m)), 1.0);
}`;

// ---------- Depth-aware (layered) lens blur ----------
// uCoc: signed blur amount per pixel in units of the full radius (see depth.js):
// > 0 behind the focus plane, < 0 in front, 0 in focus. Each blur level is
// rendered as its own layer: background layers are blended by coverage, then
// the sharp in-focus plane, then foreground layers on top (nearest last), so the
// blur of near objects spills over the subject's edges as it does with a lens.

const PREP_LEVEL = `${COMMON}
uniform sampler2D uSrc;
uniform sampler2D uCoc;
uniform float uSide;  // +1 background, -1 foreground
uniform float uLevel; // this layer's blur level
uniform float uPrev;  // neighbouring levels (-1 if none)
uniform float uNext;
uniform float uBoost;
void main() {
  float coc = texture(uCoc, vUv).r;
  float m = coc * uSide > 0.0 ? abs(coc) : 0.0;
  // Tent weight between neighbouring levels (same as levelWeight in depth.js).
  float w = 0.0;
  if (m == uLevel) w = 1.0;
  else if (uPrev >= 0.0 && m > uPrev && m < uLevel) w = (m - uPrev) / (uLevel - uPrev);
  else if (uNext >= 0.0 && m > uLevel && m < uNext) w = (uNext - m) / (uNext - uLevel);
  else if (uNext < 0.0 && m > uLevel) w = 1.0; // beyond the last level
  vec3 c = toLinear(texture(uSrc, vUv).rgb);
  float t = smoothstep(0.85, 1.0, max(c.r, max(c.g, c.b)));
  c *= 1.0 + uBoost * t * t;
  outColor = vec4(c * w, w);
}`;

// Adds one blurred layer to an accumulator. Background: weighted sum (blended
// with ONE, ONE). Foreground: "over" compositing (premultiplied result).
const ACCUM = `${COMMON}
uniform sampler2D uLayer;
uniform bool uOver;
void main() {
  vec4 g = texture(uLayer, vUv);
  outColor = uOver ? vec4(g.rgb, g.a) : vec4(g.rgb * g.a, g.a);
}`;

const COMPOSITE_DEPTH = `${COMMON}
uniform sampler2D uSrc;
uniform sampler2D uCoc;
uniform sampler2D uBg;
uniform sampler2D uFg;
uniform float uFirstLevel;
void main() {
  vec3 sharp = toLinear(texture(uSrc, vUv).rgb);
  float m = abs(texture(uCoc, vUv).r);
  float inFocus = clamp(1.0 - m / uFirstLevel, 0.0, 1.0);
  vec4 bg = texture(uBg, vUv);
  vec4 fg = texture(uFg, vUv);
  // What lies under the foreground layers: background blur, the sharp in-focus
  // plane, or (inside a foreground object) its own blur rather than sharp pixels.
  vec3 under = bg.a > 1e-3 ? bg.rgb / bg.a : (fg.a > 1e-3 ? fg.rgb / fg.a : sharp);
  vec3 base = mix(under, sharp, inFocus);
  outColor = vec4(toSrgb(fg.rgb + base * (1.0 - fg.a)), 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
  }
  return shader;
}

export class LensBlurGL {
  /** Returns a renderer, or null if WebGL2 with float render targets isn't available. */
  static create() {
    try {
      return new LensBlurGL();
    } catch (err) {
      console.warn('Lens blur unavailable, using Gaussian blur.', err);
      return null;
    }
  }

  constructor() {
    this.canvas = new OffscreenCanvas(1, 1);
    const gl = this.canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('No WebGL2 context');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('No float render targets');
    this.gl = gl;
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const link = (fsSource, uniforms) => {
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fsSource));
      gl.bindAttribLocation(p, 0, 'aPos');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      for (const name of uniforms) u[name] = gl.getUniformLocation(p, name);
      return { p, u };
    };
    this.prep = link(PREP, ['uSrc', 'uMatte', 'uBoost']);
    this.gather = link(GATHER, ['uPrep', 'uTaps', 'uTapCount', 'uRadius', 'uLod']);
    this.composite = link(COMPOSITE, ['uSrc', 'uMatte', 'uBokeh']);
    this.prepLevel = link(PREP_LEVEL, ['uSrc', 'uCoc', 'uSide', 'uLevel', 'uPrev', 'uNext', 'uBoost']);
    this.accum = link(ACCUM, ['uLayer', 'uOver']);
    this.compositeDepth = link(COMPOSITE_DEPTH, ['uSrc', 'uCoc', 'uBg', 'uFg', 'uFirstLevel']);

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const tex = (min) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.srcTex = tex(gl.LINEAR);
    this.matteTex = tex(gl.LINEAR);
    this.prepTex = tex(gl.LINEAR_MIPMAP_LINEAR);
    this.gatherTex = tex(gl.LINEAR);
    this.cocTex = tex(gl.LINEAR);
    this.bgAccTex = tex(gl.LINEAR);
    this.fgAccTex = tex(gl.LINEAR);
    this.prepFbo = gl.createFramebuffer();
    this.gatherFbo = gl.createFramebuffer();
    this.bgAccFbo = gl.createFramebuffer();
    this.fgAccFbo = gl.createFramebuffer();
    this.lastCoc = null;
    this.size = [0, 0];
    this.patterns = Object.fromEntries(SHAPES.map((s) => [s, packTaps(apertureTaps(s))]));
  }

  canRender(w, h) {
    return w <= this.maxSize && h <= this.maxSize && !this.gl.isContextLost();
  }

  allocate(hw, hh) {
    if (this.size[0] === hw && this.size[1] === hh) return;
    const gl = this.gl;
    for (const [texture, fbo] of [
      [this.prepTex, this.prepFbo],
      [this.gatherTex, this.gatherFbo],
      [this.bgAccTex, this.bgAccFbo],
      [this.fgAccTex, this.fgAccFbo],
    ]) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, hw, hh, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.size = [hw, hh];
  }

  /**
   * @param {CanvasImageSource} source full-resolution photo (drawn at w x h)
   * @param {CanvasImageSource} matte subject matte in the alpha channel (any resolution)
   * @param {{radius: number, shape: 'circle'|'hexagon', highlights: number}} opts
   *   radius in output pixels; highlights 0–1
   * @returns {OffscreenCanvas} shared canvas: copy it before the next render
   */
  render(source, matte, w, h, { radius, shape, highlights }) {
    const gl = this.gl;
    const hw = Math.max(1, Math.round(w / 2));
    const hh = Math.max(1, Math.round(h / 2));
    this.allocate(hw, hh);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, asCanvasSource(source));
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.matteTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, asCanvasSource(matte));

    // 1. prep (half resolution), then mipmaps for pre-filtered taps.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.prepFbo);
    gl.viewport(0, 0, hw, hh);
    gl.useProgram(this.prep.p);
    gl.uniform1i(this.prep.u.uSrc, 0);
    gl.uniform1i(this.prep.u.uMatte, 1);
    gl.uniform1f(this.prep.u.uBoost, highlights * 24);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.prepTex);
    gl.generateMipmap(gl.TEXTURE_2D);

    // 2. gather over the aperture.
    const pattern = this.patterns[shape] ?? this.patterns.circle;
    const radiusHalf = radius / 2;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gatherFbo);
    gl.useProgram(this.gather.p);
    gl.uniform1i(this.gather.u.uPrep, 2);
    gl.uniform4fv(this.gather.u.uTaps, pattern.data);
    gl.uniform1i(this.gather.u.uTapCount, pattern.count);
    gl.uniform2f(this.gather.u.uRadius, radiusHalf / hw, radiusHalf / hh);
    gl.uniform1f(this.gather.u.uLod, Math.max(0, Math.log2(pattern.spacing * radiusHalf)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 3. composite at full resolution.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.composite.p);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.gatherTex);
    gl.uniform1i(this.composite.u.uSrc, 0);
    gl.uniform1i(this.composite.u.uMatte, 1);
    gl.uniform1i(this.composite.u.uBokeh, 3);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }

  /** Aperture-shaped blur of the prepped layer (prepTex) into gatherTex, at `radiusHalf` px. */
  gatherPass(pattern, radiusHalf, hw, hh) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.prepTex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gatherFbo);
    gl.viewport(0, 0, hw, hh);
    gl.useProgram(this.gather.p);
    gl.uniform1i(this.gather.u.uPrep, 2);
    gl.uniform4fv(this.gather.u.uTaps, pattern.data);
    gl.uniform1i(this.gather.u.uTapCount, pattern.count);
    gl.uniform2f(this.gather.u.uRadius, radiusHalf / hw, radiusHalf / hh);
    gl.uniform1f(this.gather.u.uLod, Math.max(0, Math.log2(pattern.spacing * radiusHalf)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /**
   * Depth-aware lens blur.
   * @param {CanvasImageSource} source photo, drawn at (w, h)
   * @param {{data: Float32Array, w: number, h: number}} coc signed blur map (see depth.js), any resolution
   * @param {{radius: number, shape: string, highlights: number, levels: number[]}} opts
   *   radius: full blur radius in output pixels; levels: blur levels (relative), first is 0
   * @returns {OffscreenCanvas} shared canvas: copy it before the next render
   */
  renderDepth(source, coc, w, h, { radius, shape, highlights, levels }) {
    const gl = this.gl;
    const hw = Math.max(1, Math.round(w / 2));
    const hh = Math.max(1, Math.round(h / 2));
    this.allocate(hw, hh);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, asCanvasSource(source));
    // Always re-bind: render() uses this unit for the matte.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.cocTex);
    if (coc !== this.lastCoc) {
      // Flip rows (row 0 is the top of the photo; GL's v = 0 is the bottom).
      const flipped = new Float32Array(coc.w * coc.h);
      for (let y = 0; y < coc.h; y++) flipped.set(coc.data.subarray(y * coc.w, (y + 1) * coc.w), (coc.h - 1 - y) * coc.w);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, coc.w, coc.h, 0, gl.RED, gl.FLOAT, flipped);
      this.lastCoc = coc;
    }

    for (const fbo of [this.bgAccFbo, this.fgAccFbo]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, hw, hh);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    const pattern = this.patterns[shape] ?? this.patterns.circle;
    // Background layers (any order: they are summed), then foreground from the
    // focus plane outwards, so nearer (blurrier) layers are drawn on top.
    for (const side of [1, -1]) {
      for (let i = 1; i < levels.length; i++) {
        if (side > 0 && levels[i] > 1) continue; // the background never exceeds the full radius
        const level = levels[i];
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.prepFbo);
        gl.viewport(0, 0, hw, hh);
        gl.useProgram(this.prepLevel.p);
        gl.uniform1i(this.prepLevel.u.uSrc, 0);
        gl.uniform1i(this.prepLevel.u.uCoc, 1);
        gl.uniform1f(this.prepLevel.u.uSide, side);
        gl.uniform1f(this.prepLevel.u.uLevel, level);
        gl.uniform1f(this.prepLevel.u.uPrev, levels[i - 1]);
        const lastForSide = side > 0 ? levels[i + 1] === undefined || levels[i + 1] > 1 : i === levels.length - 1;
        gl.uniform1f(this.prepLevel.u.uNext, lastForSide ? -1 : levels[i + 1]);
        // Full highlight boost behind the subject (lights become bokeh); much less in front,
        // where large bright surfaces (plates, tablecloths) would otherwise bloom over everything.
        gl.uniform1f(this.prepLevel.u.uBoost, highlights * (side > 0 ? 24 : 4));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        this.gatherPass(pattern, Math.max(0.5, (level * radius) / 2), hw, hh);

        gl.bindFramebuffer(gl.FRAMEBUFFER, side > 0 ? this.bgAccFbo : this.fgAccFbo);
        gl.viewport(0, 0, hw, hh);
        gl.useProgram(this.accum.p);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.gatherTex);
        gl.uniform1i(this.accum.u.uLayer, 3);
        gl.uniform1i(this.accum.u.uOver, side < 0 ? 1 : 0);
        gl.enable(gl.BLEND);
        if (side > 0) gl.blendFunc(gl.ONE, gl.ONE);
        else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disable(gl.BLEND);
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.compositeDepth.p);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.bgAccTex);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.fgAccTex);
    gl.uniform1i(this.compositeDepth.u.uSrc, 0);
    gl.uniform1i(this.compositeDepth.u.uCoc, 1);
    gl.uniform1i(this.compositeDepth.u.uBg, 4);
    gl.uniform1i(this.compositeDepth.u.uFg, 5);
    gl.uniform1f(this.compositeDepth.u.uFirstLevel, levels[1]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}

function packTaps({ taps, spacing }) {
  const data = new Float32Array(MAX_TAPS * 2);
  taps.forEach(([x, y], i) => {
    data[2 * i] = x;
    data[2 * i + 1] = y;
  });
  return { data, count: taps.length, spacing };
}
