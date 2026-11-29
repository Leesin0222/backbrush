/// <reference lib="webworker" />
import { hexToRgb } from '../engine/color';
import { effectParams, px, timeSeed, type EffectContext, type EffectInstance, type Frame } from '../engine/effects';
import { bool, num, str } from '../engine/params';
import { hash2 } from '../engine/random';

/**
 * WebGL2 versions of the per-pixel effects, used for previews. Each effect is one or
 * more full-screen passes between RGBA textures; the maths follows effects.ts.
 * Effects whose output depends on scanning neighbouring data in order (pixel sort,
 * slices, blocks, smear, outline) stay on the CPU, and a stack containing any of them
 * runs entirely on the CPU so ordering is never split.
 */

export const GPU_EFFECTS = new Set(['bloom', 'chromatic', 'scanlines', 'crt', 'grain', 'wave', 'shake', 'mirror', 'invert']);

const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
uniform vec2 uSize;
out vec4 o;
ivec2 px() { return ivec2(gl_FragCoord.xy); }
vec4 at(float x, float y) { return texelFetch(uSrc, ivec2(clamp(floor(x + 0.5), 0.0, uSize.x - 1.0), clamp(floor(y + 0.5), 0.0, uSize.y - 1.0)), 0); }
float hash2(int x, int y, int seed) {
  uint h = (uint(x) * 0x27d4eb2du) ^ (uint(y) * 0x165667b1u) ^ ((uint(seed) + 0x632be5abu) * 0x9e3779b1u);
  h = (h ^ (h >> 15)) * 0x85ebca6bu;
  h = (h ^ (h >> 13)) * 0xc2b2ae35u;
  h ^= h >> 16;
  return float(h) / 4294967296.0;
}
float luma(vec3 c) { return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; }
`;

const FRAG: Record<string, string> = {
  // bloom 1/3: bright-pass (values kept in 0..1 like the CPU's 0..255 floats / 255)
  bright: `uniform float uTh;
void main() {
  vec4 c = texelFetch(uSrc, px(), 0);
  float l = luma(c.rgb) * 255.0;
  float m = l <= uTh ? 0.0 : (l - uTh) / max(1.0, 255.0 - uTh);
  o = vec4(c.rgb * m, 1.0);
}`,
  // bloom 2/3: one direction of a clamped box blur
  blur: `uniform ivec2 uDir; uniform int uR;
void main() {
  ivec2 p = px();
  vec3 acc = vec3(0.0);
  for (int i = -64; i <= 64; i++) {
    if (i < -uR || i > uR) continue;
    ivec2 q = clamp(p + uDir * i, ivec2(0), ivec2(uSize) - 1);
    acc += texelFetch(uSrc, q, 0).rgb;
  }
  o = vec4(acc / float(2 * uR + 1), 1.0);
}`,
  // bloom 3/3: add the glow
  add: `uniform sampler2D uGlow; uniform vec3 uTint; uniform float uK;
void main() {
  vec4 c = texelFetch(uSrc, px(), 0);
  vec3 g = texelFetch(uGlow, px(), 0).rgb;
  o = vec4(clamp(c.rgb + g * uK * uTint, 0.0, 1.0), c.a);
}`,
  chromatic: `uniform float uAmt; uniform int uRadial; uniform vec2 uDir;
void main() {
  ivec2 p = px();
  float x = float(p.x), y = float(p.y);
  vec2 d = uRadial == 1 ? vec2((x - uSize.x / 2.0) / (uSize.x / 2.0), (y - uSize.y / 2.0) / (uSize.y / 2.0)) * uAmt : uDir * uAmt;
  vec4 c = texelFetch(uSrc, p, 0);
  o = vec4(at(x + d.x, y + d.y).r, c.g, at(x - d.x, y - d.y).b, c.a);
}`,
  scanlines: `uniform int uSp, uTh, uShift, uVertical; uniform float uMul;
void main() {
  ivec2 p = px();
  vec4 c = texelFetch(uSrc, p, 0);
  int k = uVertical == 1 ? p.x : p.y;
  int m = ((k + uShift) % uSp + uSp) % uSp;
  o = m < uTh ? vec4(c.rgb * uMul, c.a) : c;
}`,
  crt: `uniform float uK, uVig, uMask;
void main() {
  ivec2 p = px();
  vec4 c0 = texelFetch(uSrc, p, 0);
  float u = (float(p.x) + 0.5) / uSize.x * 2.0 - 1.0;
  float v = (float(p.y) + 0.5) / uSize.y * 2.0 - 1.0;
  float su = u * (1.0 + uK * v * v), sv = v * (1.0 + uK * u * u);
  if (abs(su) > 1.0 || abs(sv) > 1.0) { o = vec4(0.0, 0.0, 0.0, c0.a); return; }
  float sx = (su + 1.0) * 0.5, sy = (sv + 1.0) * 0.5;
  vec4 c = at(sx * uSize.x - 0.5, sy * uSize.y - 0.5);
  float shade = uVig > 0.0 ? pow(max(0.0, 16.0 * sx * sy * (1.0 - sx) * (1.0 - sy)), uVig * 0.35) : 1.0;
  int col = p.x % 3;
  vec3 mask = vec3(col == 0 ? 1.0 : 1.0 - uMask * 0.6, col == 1 ? 1.0 : 1.0 - uMask * 0.6, col == 2 ? 1.0 : 1.0 - uMask * 0.6);
  o = vec4(c.rgb * shade * mask, c0.a);
}`,
  grain: `uniform float uAmt; uniform int uMono, uSeed;
void main() {
  ivec2 p = px();
  vec4 c = texelFetch(uSrc, p, 0);
  vec3 n = uMono == 1
    ? vec3(hash2(p.x, p.y, uSeed) - 0.5)
    : vec3(hash2(p.x, p.y, uSeed) - 0.5, hash2(p.x, p.y, uSeed + 101) - 0.5, hash2(p.x, p.y, uSeed + 202) - 0.5);
  o = vec4(clamp(c.rgb + n * uAmt / 255.0, 0.0, 1.0), c.a);
}`,
  wave: `uniform float uAmp, uWl, uPhase; uniform int uHorizontal;
void main() {
  ivec2 p = px();
  float x = float(p.x), y = float(p.y);
  vec4 c0 = texelFetch(uSrc, p, 0);
  vec4 s = uHorizontal == 1
    ? at(x + uAmp * sin(y / uWl * 6.283185307179586 + uPhase), y)
    : at(x, y + uAmp * sin(x / uWl * 6.283185307179586 + uPhase));
  o = vec4(s.rgb, c0.a);
}`,
  shake: `uniform vec2 uOff;
void main() {
  ivec2 p = px();
  vec4 c0 = texelFetch(uSrc, p, 0);
  o = vec4(at(float(p.x) - uOff.x, float(p.y) - uOff.y).rgb, c0.a);
}`,
  mirror: `uniform int uMx, uMy;
void main() {
  ivec2 p = px();
  ivec2 s = p;
  if (uMx == 1 && float(p.x) >= uSize.x / 2.0) s.x = int(uSize.x) - 1 - p.x;
  if (uMy == 1 && float(p.y) >= uSize.y / 2.0) s.y = int(uSize.y) - 1 - p.y;
  o = vec4(texelFetch(uSrc, s, 0).rgb, texelFetch(uSrc, p, 0).a);
}`,
  invert: `uniform float uA;
void main() {
  vec4 c = texelFetch(uSrc, px(), 0);
  o = vec4(c.rgb + (1.0 - 2.0 * c.rgb) * uA, c.a);
}`,
};

interface Fx {
  gl: WebGL2RenderingContext;
  progs: Map<string, { prog: WebGLProgram; loc: Map<string, WebGLUniformLocation | null> }>;
  tex: WebGLTexture[];
  fb: WebGLFramebuffer;
  vb: WebGLBuffer;
  size: [number, number];
  halfFloat: boolean;
}

let fx: Fx | null | undefined;

function init(): Fx | null {
  try {
    if (typeof OffscreenCanvas === 'undefined') return null;
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false });
    if (!gl) return null;
    // float render targets keep the glow's precision; RGBA8 works too, just coarser
    const halfFloat = !!gl.getExtension('EXT_color_buffer_float');
    const vb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const tex = Array.from({ length: 4 }, () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    });
    return { gl, progs: new Map(), tex, fb: gl.createFramebuffer()!, vb, size: [0, 0], halfFloat };
  } catch (e) {
    console.warn('WebGL2 effects unavailable:', e);
    return null;
  }
}

function program(f: Fx, name: string) {
  let p = f.progs.get(name);
  if (p) return p;
  const gl = f.gl;
  const sh = (type: number, code: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, code);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, HEAD + FRAG[name]));
  gl.bindAttribLocation(prog, 0, 'p');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(prog)}`);
  p = { prog, loc: new Map() };
  f.progs.set(name, p);
  return p;
}

/** Ping-pong pass runner. Textures 0/1 hold the image, 2/3 are bloom scratch. */
class Passes {
  cur = 0;
  constructor(private f: Fx, private w: number, private h: number) {}

  run(name: string, uniforms: Record<string, number | number[] | { tex: number; unit: number }>, from = this.cur, to = 1 - this.cur): void {
    const { gl } = this.f;
    const p = program(this.f, name);
    gl.useProgram(p.prog);
    const u = (k: string) => {
      if (!p.loc.has(k)) p.loc.set(k, gl.getUniformLocation(p.prog, k));
      return p.loc.get(k)!;
    };
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.f.tex[from]);
    gl.uniform1i(u('uSrc'), 0);
    gl.uniform2f(u('uSize'), this.w, this.h);
    for (const [k, v] of Object.entries(uniforms)) {
      if (typeof v === 'object' && !Array.isArray(v)) {
        gl.activeTexture(gl.TEXTURE0 + v.unit);
        gl.bindTexture(gl.TEXTURE_2D, this.f.tex[v.tex]);
        gl.uniform1i(u(k), v.unit);
      } else if (Array.isArray(v)) {
        if (k.startsWith('i:')) gl.uniform2i(u(k.slice(2)), v[0], v[1]);
        else if (v.length === 2) gl.uniform2f(u(k), v[0], v[1]);
        else gl.uniform3f(u(k), v[0], v[1], v[2]);
      } else if (k.startsWith('i:')) gl.uniform1i(u(k.slice(2)), v);
      else gl.uniform1f(u(k), v);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.f.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.f.tex[to], 0);
    gl.viewport(0, 0, this.w, this.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (from === this.cur && to === 1 - this.cur) this.cur = to;
  }
}

/**
 * Applies the effect stack on the GPU, in place. Returns false (leaving the frame
 * untouched) if the stack needs the CPU or WebGL2 isn't usable.
 */
export function gpuEffects(frame: Frame, effects: EffectInstance[], ctx: EffectContext): boolean {
  const active = effects.filter((e) => e.enabled);
  if (!active.length || active.some((e) => !GPU_EFFECTS.has(e.type))) return false;
  if (fx === undefined) fx = init();
  if (!fx) return false;
  const f = fx;
  const gl = f.gl;
  const { width: w, height: h } = frame;
  if (w > gl.getParameter(gl.MAX_TEXTURE_SIZE) || h > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false;
  try {
    if (f.size[0] !== w || f.size[1] !== h) {
      f.tex.forEach((t, i) => {
        gl.bindTexture(gl.TEXTURE_2D, t);
        if (i >= 2 && f.halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      });
      f.size = [w, h];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, f.vb);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindTexture(gl.TEXTURE_2D, f.tex[0]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.length));
    const passes = new Passes(f, w, h);

    for (const e of active) {
      const p = effectParams(e);
      switch (e.type) {
        case 'bloom': {
          const r = Math.min(64, Math.max(0, Math.round(px(p, 'radius', ctx, 8))));
          const [tr, tg, tb] = hexToRgb(str(p, 'tint', '#ffffff')).map((v) => v / 255);
          passes.run('bright', { uTh: num(p, 'threshold') * 255 }, passes.cur, 2);
          if (r > 0)
            for (let k = 0; k < 3; k++) {
              passes.run('blur', { 'i:uDir': [1, 0], 'i:uR': r }, 2, 3);
              passes.run('blur', { 'i:uDir': [0, 1], 'i:uR': r }, 3, 2);
            }
          passes.run('add', { uGlow: { tex: 2, unit: 1 }, uTint: [tr, tg, tb], uK: num(p, 'intensity') });
          break;
        }
        case 'chromatic': {
          const a = (num(p, 'angle') * Math.PI) / 180;
          passes.run('chromatic', { uAmt: px(p, 'amount', ctx), 'i:uRadial': str(p, 'mode') === 'radial' ? 1 : 0, uDir: [Math.cos(a), Math.sin(a)] });
          break;
        }
        case 'scanlines': {
          const sp = Math.max(2, Math.round(px(p, 'spacing', ctx, 3)));
          passes.run('scanlines', {
            'i:uSp': sp,
            'i:uTh': Math.max(1, Math.min(sp - 1, Math.round(px(p, 'thickness', ctx, 1)))),
            'i:uShift': Math.floor(ctx.time * px(p, 'speed', ctx)),
            'i:uVertical': bool(p, 'vertical') ? 1 : 0,
            uMul: 1 - num(p, 'intensity'),
          });
          break;
        }
        case 'crt':
          passes.run('crt', { uK: num(p, 'curvature'), uVig: num(p, 'vignette'), uMask: num(p, 'mask') });
          break;
        case 'grain':
          passes.run('grain', { uAmt: num(p, 'amount') * 255, 'i:uMono': bool(p, 'mono', true) ? 1 : 0, 'i:uSeed': bool(p, 'animate', true) ? ctx.frame + 1 : 1 });
          break;
        case 'wave':
          passes.run('wave', {
            uAmp: px(p, 'amplitude', ctx),
            uWl: Math.max(1, px(p, 'wavelength', ctx, 80)),
            uPhase: ctx.time * num(p, 'speed') * Math.PI * 2,
            'i:uHorizontal': str(p, 'direction') === 'h' ? 1 : 0,
          });
          break;
        case 'shake': {
          const seed = timeSeed(p, ctx);
          const amt = px(p, 'amount', ctx);
          passes.run('shake', { uOff: [Math.round((hash2(0, 0, seed) * 2 - 1) * amt), Math.round((hash2(1, 0, seed) * 2 - 1) * amt)] });
          break;
        }
        case 'mirror': {
          const mode = str(p, 'mode', 'h');
          passes.run('mirror', { 'i:uMx': mode === 'h' || mode === 'quad' ? 1 : 0, 'i:uMy': mode === 'v' || mode === 'quad' ? 1 : 0 });
          break;
        }
        case 'invert':
          passes.run('invert', { uA: num(p, 'amount', 1) });
          break;
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, f.tex[passes.cur], 0);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    if (gl.getError() !== gl.NO_ERROR) return false;
    frame.data.set(out);
    return true;
  } catch (e) {
    console.warn('WebGL2 effects failed, using CPU:', e);
    return false;
  }
}
