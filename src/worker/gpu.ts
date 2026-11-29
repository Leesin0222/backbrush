/// <reference lib="webworker" />
import { algorithmParams, ALGORITHM_MAP, effectiveMotion, matrixOffsets } from '../engine/dither';
import { num } from '../engine/params';
import type { DitherAccel } from '../engine/pipeline';
import { bayer, blueNoise, clusterDot, type ThresholdMatrix } from '../engine/thresholds';

/**
 * WebGL2 fast path for previews: tone adjustments plus every threshold-based dither
 * (ordered, noise, pattern) run in one fragment shader. The maths mirrors the CPU
 * engine (same hash, same 6-bit colour binning, same pattern formulas) so the result
 * matches to within float rounding. Error diffusion, ASCII and CMYK stay on the CPU.
 */

const MATRIX: Partial<Record<string, () => ThresholdMatrix>> = {
  bayer2: () => bayer(2),
  bayer4: () => bayer(4),
  bayer8: () => bayer(8),
  bayer16: () => bayer(16),
  cluster4: () => clusterDot(4),
  cluster8: () => clusterDot(8),
  blue: () => blueNoise(),
};
const PATTERNS = ['dots', 'diamond', 'square', 'lines', 'crosshatch', 'rings', 'waves', 'spiral'];
const KIND: Record<string, number> = { threshold: 0, random: 1, ign: 2 };
Object.keys(MATRIX).forEach((k) => (KIND[k] = 3));
PATTERNS.forEach((k, i) => (KIND[k] = 10 + i));
const DIST: Record<string, number> = { rgb: 0, redmean: 1, oklab: 2, linear: 3 };

const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;      // RGBA8 source
uniform sampler2D uPal;      // 256×4 RGBA32F: rgb, linear rgb, oklab, lumaOrder
uniform sampler2D uMat;      // threshold matrix (R32F)
uniform int uMatSize;
uniform ivec2 uMatOff;
uniform int uKind, uN, uRamp, uLinear, uDist, uSeed;
uniform float uSpread, uBias, uJitter, uSpacing, uSpacingLin;
uniform vec2 uSize, uOff, uIgnOff;
uniform float uScale, uAngle;
// adjustments
uniform float uBp, uLevel, uBright, uCf, uInvGamma, uSat;
uniform int uInvert, uLevels, uHue;
uniform mat3 uHueM;
out vec4 outColor;

const float TAU = 6.283185307179586;

float hash2(int x, int y, int seed) {
  uint h = (uint(x) * 0x27d4eb2du) ^ (uint(y) * 0x165667b1u) ^ ((uint(seed) + 0x632be5abu) * 0x9e3779b1u);
  h = (h ^ (h >> 15)) * 0x85ebca6bu;
  h = (h ^ (h >> 13)) * 0xc2b2ae35u;
  h ^= h >> 16;
  return float(h) / 4294967296.0;
}

float toLin(float v) {
  float c = clamp(v, 0.0, 255.0) / 255.0;
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}
float fromLin(float c) {
  if (c <= 0.0) return 0.0;
  if (c >= 1.0) return 255.0;
  return 255.0 * (c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055);
}
float luma(vec3 c) { return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; }

vec3 oklab(vec3 c) {
  vec3 l = vec3(toLin(c.r), toLin(c.g), toLin(c.b));
  float L = pow(0.4122214708 * l.r + 0.5363325363 * l.g + 0.0514459929 * l.b, 1.0 / 3.0);
  float M = pow(0.2119034982 * l.r + 0.6806995451 * l.g + 0.1073969566 * l.b, 1.0 / 3.0);
  float S = pow(0.0883024619 * l.r + 0.2817188376 * l.g + 0.6299787005 * l.b, 1.0 / 3.0);
  return vec3(0.2104542553 * L + 0.793617785 * M - 0.0040720468 * S,
              1.9779984951 * L - 2.428592205 * M + 0.4505937099 * S,
              0.0259040371 * L + 0.7827717662 * M - 0.808675766 * S);
}

// Nearest palette index, memo-binned to 6 bits per channel exactly like the CPU Quantizer.
int nearest(vec3 c) {
  vec3 q = floor(clamp(c, 0.0, 255.0) / 4.0) * 4.0 + 2.0;
  vec3 qk = uDist == 2 ? oklab(q) : uDist == 3 ? vec3(toLin(q.r), toLin(q.g), toLin(q.b)) * 255.0 : q;
  int best = 0;
  float bestD = 1e30;
  for (int i = 0; i < 256; i++) {
    if (i >= uN) break;
    vec3 p = texelFetch(uPal, ivec2(i, uDist == 2 ? 2 : uDist == 3 ? 1 : 0), 0).rgb;
    vec3 d = qk - p;
    float dist;
    if (uDist == 1) {
      float rm = (q.r + p.r) * 0.5;
      dist = (2.0 + rm / 256.0) * d.r * d.r + 4.0 * d.g * d.g + (2.0 + (255.0 - rm) / 256.0) * d.b * d.b;
    } else dist = dot(d, d);
    if (dist < bestD) { bestD = dist; best = i; }
  }
  return best;
}

// Linear-light lookup, binned on a square-root grid exactly like Quantizer.nearestLin.
int nearestLin(vec3 l) {
  vec3 k = floor(sqrt(clamp(l, 0.0, 1.0)) * 63.0 + 0.5);
  vec3 c = k * k / 3969.0 * 255.0;
  int best = 0;
  float bestD = 1e30;
  for (int i = 0; i < 256; i++) {
    if (i >= uN) break;
    vec3 d = c - texelFetch(uPal, ivec2(i, 1), 0).rgb;
    float dist = dot(d, d);
    if (dist < bestD) { bestD = dist; best = i; }
  }
  return best;
}

float fract1(float v) { return v - floor(v); }
float stripe(float v) { return 1.0 - 2.0 * abs(fract1(v) - 0.5); }

float pattern(int k, float x, float y) {
  float s = max(1.0, uScale);
  float a = uAngle * 3.141592653589793 / 180.0;
  float cs = cos(a) / s, sn = sin(a) / s;
  float px = x + 0.5 + uOff.x, py = y + 0.5 + uOff.y;
  float u = px * cs + py * sn, v = -px * sn + py * cs;
  vec2 cxy = uSize * 0.5;
  if (k == 0) { // dots
    float fu = fract1(u) - 0.5, fv = fract1(v) - 0.5;
    float r = sqrt(fu * fu + fv * fv);
    if (r <= 0.5) return 1.0 - 3.141592653589793 * r * r;
    return ((1.0 - 3.141592653589793 / 4.0) * (0.7071067811865476 - r)) / (0.7071067811865476 - 0.5);
  }
  if (k == 1) { // diamond
    float d = abs(fract1(u) - 0.5) + abs(fract1(v) - 0.5);
    return d <= 0.5 ? 1.0 - 2.0 * d * d : 2.0 * (1.0 - d) * (1.0 - d);
  }
  if (k == 2) { // square
    float m = max(abs(fract1(u) - 0.5), abs(fract1(v) - 0.5));
    return 1.0 - 4.0 * m * m;
  }
  if (k == 3) return stripe(v); // lines
  if (k == 4) { // crosshatch
    float ta = stripe(v);
    return ta > 0.5 ? ta : stripe(u) * 0.5;
  }
  if (k == 5) { // rings
    vec2 d = vec2(x + 0.5 + uOff.x, y + 0.5 + uOff.y) - cxy;
    return stripe(length(d) / s);
  }
  if (k == 6) return stripe(v + 0.6 * sin(u * 0.9)); // waves
  // spiral
  vec2 d = vec2(x + 0.5, y + 0.5) - cxy;
  float th = (atan(d.y, d.x) + a) / TAU;
  return stripe(length(d) / s + th + uOff.x / s);
}

float threshold(int x, int y) {
  if (uKind == 0) return 0.5;
  if (uKind == 1) return hash2(x, y, uSeed);
  if (uKind == 2) {
    float v = 0.06711056 * (float(x) + uIgnOff.x) + 0.00583715 * (float(y) + uIgnOff.y);
    return fract1(52.9829189 * fract1(v));
  }
  if (uKind == 3) {
    int n = uMatSize;
    int mx = ((x + uMatOff.x) % n + n) % n;
    int my = ((y + uMatOff.y) % n + n) % n;
    return texelFetch(uMat, ivec2(mx, my), 0).r;
  }
  return pattern(uKind - 10, float(x), float(y));
}

vec3 adjust(vec4 s) {
  vec3 c = s.rgb * 255.0 * s.a + 255.0 * (1.0 - s.a);
  if (uLevels == 1) c = (c - uBp) * uLevel;
  if (uHue == 1) c = uHueM * c;
  if (uSat != 1.0) { float l = luma(c); c = l + (c - l) * uSat; }
  c = (c - 128.0) * uCf + 128.0 + uBright;
  if (uInvGamma != 1.0) c = 255.0 * pow(max(c, 0.0) / 255.0, vec3(uInvGamma));
  if (uInvert == 1) c = 255.0 - c;
  return clamp(c, 0.0, 255.0);
}

void main() {
  int x = int(gl_FragCoord.x);
  int y = int(gl_FragCoord.y);
  vec3 c = adjust(texelFetch(uSrc, ivec2(x, y), 0));
  float t = uKind == 0 ? 0.5 : 0.5 + (threshold(x, y) - 0.5) * uSpread;
  if (uJitter > 0.0) t += (hash2(x, y, uSeed) - 0.5) * uJitter;
  int idx;
  if (uRamp == 1) {
    float n1 = float(uN - 1);
    float v;
    if (uLinear == 1 && uN >= 2) {
      float Y = 0.2126 * toLin(c.r) + 0.7152 * toLin(c.g) + 0.0722 * toLin(c.b);
      float pos = clamp(fromLin(Y) / 255.0 * n1, 0.0, n1);
      float seg = min(n1 - 1.0, floor(pos));
      float s0 = toLin(seg / n1 * 255.0), s1 = toLin((seg + 1.0) / n1 * 255.0);
      v = seg + clamp((Y - s0) / (s1 - s0), 0.0, 1.0);
    } else v = clamp(luma(c) / 255.0 * n1, 0.0, n1);
    float base = floor(v);
    int k = base >= n1 ? uN - 1 : (v - base > t - uBias ? int(base) + 1 : int(base));
    idx = int(texelFetch(uPal, ivec2(k, 3), 0).r);
  } else if (uLinear == 1) {
    float off = uSpacingLin * (0.5 - t + uBias) / 255.0;
    idx = nearestLin(vec3(toLin(c.r), toLin(c.g), toLin(c.b)) + off);
  } else {
    idx = nearest(c + uSpacing * (0.5 - t + uBias));
  }
  outColor = vec4(texelFetch(uPal, ivec2(idx, 0), 0).rgb / 255.0, 1.0);
}`;

interface Gpu {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  loc: Map<string, WebGLUniformLocation | null>;
  src: WebGLTexture;
  pal: WebGLTexture;
  mat: WebGLTexture;
  out: WebGLTexture;
  fb: WebGLFramebuffer;
  matKey: string;
  outSize: [number, number];
}

let gpu: Gpu | null | undefined;

function init(): Gpu | null {
  try {
    if (typeof OffscreenCanvas === 'undefined') return null;
    const canvas = new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
    if (!gl) return null;
    const sh = (type: number, code: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const pLoc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(pLoc);
    gl.vertexAttribPointer(pLoc, 2, gl.FLOAT, false, 0, 0);
    const tex = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const g: Gpu = {
      gl,
      prog,
      loc: new Map(),
      src: tex(),
      pal: tex(),
      mat: tex(),
      out: tex(),
      fb: gl.createFramebuffer()!,
      matKey: '',
      outSize: [0, 0],
    };
    return g;
  } catch (e) {
    console.warn('WebGL2 path unavailable:', e);
    return null;
  }
}

function u(g: Gpu, name: string): WebGLUniformLocation | null {
  if (!g.loc.has(name)) g.loc.set(name, g.gl.getUniformLocation(g.prog, name));
  return g.loc.get(name)!;
}

function hueMatrix(deg: number): number[] {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // row-major from adjust.ts, transposed for GLSL's column-major mat3
  const m = [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function gpuAvailable(): boolean {
  if (gpu === undefined) gpu = init();
  return gpu !== null;
}

/** Accelerator for the pipeline; returns null whenever the CPU must handle the frame. */
export const gpuDither: DitherAccel = ({ data, width: w, height: h, settings: s, motion, quantizer: q }) => {
  const kind = KIND[s.dither.algorithm];
  if (kind === undefined || s.adjust.blur > 0 || s.adjust.sharpen > 0) return null;
  if (!gpuAvailable()) return null;
  const g = gpu!;
  const gl = g.gl;
  if (w > gl.getParameter(gl.MAX_TEXTURE_SIZE) || h > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;
  try {
    const d = s.dither;
    const m = effectiveMotion(d, motion);
    const p = algorithmParams(d);
    gl.useProgram(g.prog);

    // source
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.src);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer, data.byteOffset, data.length));
    gl.uniform1i(u(g, 'uSrc'), 0);

    // palette rows: rgb, linear, oklab, lumaOrder
    const pal = new Float32Array(256 * 4 * 4);
    for (let i = 0; i < q.n; i++) {
      pal.set([q.rgb[i * 3], q.rgb[i * 3 + 1], q.rgb[i * 3 + 2], 1], i * 4);
      pal.set([q.lin[i * 3], q.lin[i * 3 + 1], q.lin[i * 3 + 2], 1], (256 + i) * 4);
      pal.set([...q.labOf(i), 1], (512 + i) * 4);
      pal[(768 + i) * 4] = q.lumaOrder[i];
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, g.pal);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 4, 0, gl.RGBA, gl.FLOAT, pal);
    gl.uniform1i(u(g, 'uPal'), 1);

    // threshold matrix
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, g.mat);
    const matFn = MATRIX[d.algorithm];
    const key = matFn ? d.algorithm : 'none';
    if (g.matKey !== key) {
      const mat = matFn ? matFn() : { size: 1, values: new Float32Array([0.5]) };
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, mat.size, mat.size, 0, gl.RED, gl.FLOAT, mat.values);
      g.matKey = key;
      gl.uniform1i(u(g, 'uMatSize'), mat.size);
    }
    gl.uniform1i(u(g, 'uMat'), 2);
    const [ox, oy] = matrixOffsets(d.algorithm, m);
    gl.uniform2i(u(g, 'uMatOff'), ox, oy);

    gl.uniform1i(u(g, 'uKind'), kind);
    gl.uniform1i(u(g, 'uN'), q.n);
    gl.uniform1i(u(g, 'uRamp'), d.colorMode === 'ramp' ? 1 : 0);
    gl.uniform1i(u(g, 'uLinear'), d.linear ? 1 : 0);
    gl.uniform1i(u(g, 'uDist'), DIST[q.mode] ?? 0);
    gl.uniform1i(u(g, 'uSeed'), m.seed);
    gl.uniform1f(u(g, 'uSpread'), d.spread);
    gl.uniform1f(u(g, 'uBias'), Math.max(-1, Math.min(1, d.bias + m.biasOffset)));
    gl.uniform1f(u(g, 'uJitter'), m.jitter);
    gl.uniform1f(u(g, 'uSpacing'), q.spacing);
    gl.uniform1f(u(g, 'uSpacingLin'), q.spacingLinear);
    gl.uniform2f(u(g, 'uSize'), w, h);
    gl.uniform2f(u(g, 'uOff'), m.offX, m.offY);
    const ign = (m.seed % 64) * 5.588238;
    gl.uniform2f(u(g, 'uIgnOff'), m.offX + ign, m.offY + ign);
    gl.uniform1f(u(g, 'uScale'), num(p, 'scale', 8) * m.scaleMul);
    gl.uniform1f(u(g, 'uAngle'), num(p, 'angle', 0) + m.angle);

    // adjustments (same formulas as adjust.ts)
    const a = s.adjust;
    const bp = a.blackPoint * 255;
    const wp = Math.max(bp + 1, a.whitePoint * 255);
    gl.uniform1i(u(g, 'uLevels'), bp !== 0 || wp !== 255 ? 1 : 0);
    gl.uniform1f(u(g, 'uBp'), bp);
    gl.uniform1f(u(g, 'uLevel'), 255 / (wp - bp));
    gl.uniform1f(u(g, 'uBright'), a.brightness * 255);
    gl.uniform1f(u(g, 'uCf'), Math.tan(((Math.max(-0.999, Math.min(0.999, a.contrast)) + 1) * Math.PI) / 4));
    gl.uniform1f(u(g, 'uInvGamma'), 1 / Math.max(0.01, a.gamma));
    gl.uniform1f(u(g, 'uSat'), a.saturation);
    gl.uniform1i(u(g, 'uInvert'), a.invert ? 1 : 0);
    gl.uniform1i(u(g, 'uHue'), a.hue !== 0 ? 1 : 0);
    gl.uniformMatrix3fv(u(g, 'uHueM'), false, hueMatrix(a.hue));

    // render target
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, g.out);
    if (g.outSize[0] !== w || g.outSize[1] !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      g.outSize = [w, h];
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.out, 0);
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const out = new Uint8ClampedArray(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    if (gl.getError() !== gl.NO_ERROR) return null;
    return out;
  } catch (e) {
    console.warn('WebGL2 dither failed, using CPU:', e);
    return null;
  }
};

/** True when the current settings can take the GPU path (used for status display). */
export function gpuEligible(algorithm: string): boolean {
  return KIND[algorithm] !== undefined && ALGORITHM_MAP.has(algorithm);
}
