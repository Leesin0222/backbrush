import { asciiArt, CHARSETS } from './ascii';
import { clamp, fromLinear, luma, toLinear } from './color';
import { diffuse, KERNELS, riemersma, type DiffuseTarget } from './diffusion';
import { bool, num, range, select, str, text, toggle, when, type ParamDef, type Params } from './params';
import type { Quantizer } from './palette';
import { hash2 } from './random';
import {
  bayer,
  blueNoise,
  clusterDot,
  ignFn,
  matrixFn,
  patternFn,
  whiteNoiseFn,
  type PatternKind,
  type ThresholdFn,
} from './thresholds';

export type Category = 'basic' | 'diffusion' | 'ordered' | 'pattern' | 'special';

export const CATEGORY_LABELS: Record<Category, string> = {
  basic: 'Basic',
  diffusion: 'Error Diffusion',
  ordered: 'Ordered',
  pattern: 'Pattern',
  special: 'Special',
};

export interface AlgorithmDef {
  id: string;
  name: string;
  category: Category;
  params: ParamDef[];
}

export type ColorMode = 'ramp' | 'rgb';

export interface DitherSettings {
  algorithm: string;
  colorMode: ColorMode;
  /** Strength of the dither: diffusion amount, or threshold spread. 0..1.5 */
  spread: number;
  /** Tonal bias, -1..1. Positive is lighter. */
  bias: number;
  serpentine: boolean;
  /**
   * Gamma-correct dithering: mix pixels in linear light so the average *brightness*
   * of a dithered area matches the source, instead of the average sRGB code value.
   */
  linear: boolean;
  /** Per-algorithm parameters, keyed by algorithm id. */
  params: Record<string, Params>;
}

/** Time-varying inputs used for animated dithering. */
export interface Motion {
  seed: number;
  /** Per-frame noise added before quantisation (0..1). */
  jitter: number;
  offX: number;
  offY: number;
  angle: number;
  biasOffset: number;
  scaleMul: number;
}

/** Noise floor applied while boiling so every algorithm visibly reseeds. */
const BOIL_JITTER = 0.12;

export const STILL: Motion = { seed: 0, jitter: 0, offX: 0, offY: 0, angle: 0, biasOffset: 0, scaleMul: 1 };

const patternParams = (scale: number, angle: number): ParamDef[] => [
  range('scale', 'Cell size', 2, 64, 1, scale, 'px'),
  range('angle', 'Angle', -90, 90, 1, angle, '°'),
];

const diffusionAlgos: AlgorithmDef[] = Object.entries(KERNELS).map(([id, k]) => ({
  id,
  name: k.name,
  category: 'diffusion',
  params: [],
}));

export const ALGORITHMS: AlgorithmDef[] = [
  { id: 'threshold', name: 'Threshold (none)', category: 'basic', params: [] },
  { id: 'random', name: 'White Noise', category: 'basic', params: [] },
  ...diffusionAlgos,
  {
    id: 'riemersma',
    name: 'Riemersma (Hilbert)',
    category: 'diffusion',
    params: [range('history', 'History', 2, 64, 1, 16), range('decay', 'Decay', 0.01, 1, 0.01, 0.0625)],
  },
  { id: 'bayer2', name: 'Bayer 2×2', category: 'ordered', params: [] },
  { id: 'bayer4', name: 'Bayer 4×4', category: 'ordered', params: [] },
  { id: 'bayer8', name: 'Bayer 8×8', category: 'ordered', params: [] },
  { id: 'bayer16', name: 'Bayer 16×16', category: 'ordered', params: [] },
  { id: 'cluster4', name: 'Clustered Dot 4×4', category: 'ordered', params: [] },
  { id: 'cluster8', name: 'Clustered Dot 8×8', category: 'ordered', params: [] },
  { id: 'blue', name: 'Blue Noise', category: 'ordered', params: [] },
  { id: 'ign', name: 'Interleaved Gradient', category: 'ordered', params: [] },
  { id: 'dots', name: 'Halftone Dots', category: 'pattern', params: patternParams(8, 45) },
  { id: 'diamond', name: 'Halftone Diamond', category: 'pattern', params: patternParams(8, 45) },
  { id: 'square', name: 'Halftone Square', category: 'pattern', params: patternParams(8, 0) },
  { id: 'lines', name: 'Line Screen', category: 'pattern', params: patternParams(6, 0) },
  { id: 'crosshatch', name: 'Crosshatch', category: 'pattern', params: patternParams(8, 45) },
  { id: 'rings', name: 'Concentric Rings', category: 'pattern', params: [range('scale', 'Ring size', 2, 64, 1, 8, 'px')] },
  { id: 'waves', name: 'Wave Lines', category: 'pattern', params: patternParams(7, 0) },
  { id: 'spiral', name: 'Spiral', category: 'pattern', params: patternParams(8, 0) },
  {
    id: 'ascii',
    name: 'ASCII / Glyphs',
    category: 'special',
    params: [
      range('scale', 'Glyph size', 1, 4, 1, 1, '×'),
      select('charset', 'Characters', Object.entries(CHARSETS).map(([k, v]) => [k, v.label]), 'ascii'),
      when(text('chars', 'Your characters', ' .:-=+*#%@', 64), (p) => p.charset === 'custom'),
      when(text('text', 'Text', 'BACKBRUSH ', 400), (p) => p.charset === 'text'),
      select('color', 'Coloring', [['mono', 'Ink on paper'], ['color', 'Palette color']], 'mono'),
      toggle('invert', 'Dark ink on light paper', false),
      toggle('diffuse', 'Smooth tones', true),
    ],
  },
  {
    id: 'cmyk',
    name: 'CMYK Halftone',
    category: 'special',
    params: [
      range('scale', 'Cell size', 2, 48, 1, 8, 'px'),
      range('angle', 'Screen rotation', -45, 45, 1, 0, '°'),
      select('shape', 'Dot shape', [['dots', 'Round'], ['diamond', 'Diamond'], ['square', 'Square'], ['lines', 'Lines']], 'dots'),
      range('gcr', 'Black generation', 0, 1, 0.01, 1),
      toggle('paper', 'Warm paper', false),
    ],
  },
];

export const ALGORITHM_MAP = new Map(ALGORITHMS.map((a) => [a.id, a]));

export function algorithmParams(s: DitherSettings): Params {
  const def = ALGORITHM_MAP.get(s.algorithm);
  const out: Params = {};
  for (const p of def?.params ?? []) out[p.key] = p.default;
  return { ...out, ...(s.params[s.algorithm] ?? {}) };
}

/** Motion actually used for an algorithm (boiling adds a noise floor where the seed alone does nothing). */
export function effectiveMotion(s: DitherSettings, m: Motion): Motion {
  const cat = ALGORITHM_MAP.get(s.algorithm)?.category;
  if (m.seed && m.jitter < BOIL_JITTER && (cat === 'diffusion' || cat === 'pattern' || s.algorithm === 'cmyk')) return { ...m, jitter: BOIL_JITTER };
  return m;
}

/** Integer phase offsets used by matrix dithers for a given motion (shared with the GPU path). */
export function matrixOffsets(id: string, m: Motion): [number, number] {
  if (id === 'blue')
    return [
      Math.round(m.offX + (m.seed ? Math.floor(hash2(m.seed, 1, 99) * 64) : 0)),
      Math.round(m.offY + (m.seed ? Math.floor(hash2(m.seed, 2, 99) * 64) : 0)),
    ];
  return [Math.round(m.offX + m.seed * 5), Math.round(m.offY + m.seed * 2)];
}

function thresholdFor(id: string, p: Params, w: number, h: number, m: Motion): ThresholdFn | null {
  // when boiling, matrices jump to a new phase each reseed (see matrixOffsets)
  const [bx, by] = matrixOffsets(id, m);
  switch (id) {
    case 'bayer2':
      return matrixFn(bayer(2), bx, by);
    case 'bayer4':
      return matrixFn(bayer(4), bx, by);
    case 'bayer8':
      return matrixFn(bayer(8), bx, by);
    case 'bayer16':
      return matrixFn(bayer(16), bx, by);
    case 'cluster4':
      return matrixFn(clusterDot(4), bx, by);
    case 'cluster8':
      return matrixFn(clusterDot(8), bx, by);
    case 'blue':
      return matrixFn(blueNoise(), bx, by);
    case 'ign':
      return ignFn(m.offX + (m.seed % 64) * 5.588238, m.offY + (m.seed % 64) * 5.588238);
    case 'random':
      return whiteNoiseFn(m.seed);
    case 'dots':
    case 'diamond':
    case 'square':
    case 'lines':
    case 'crosshatch':
    case 'rings':
    case 'waves':
    case 'spiral':
      return patternFn(id as PatternKind, {
        scale: num(p, 'scale', 8) * m.scaleMul,
        angle: num(p, 'angle', 0) + m.angle,
        width: w,
        height: h,
        offX: m.offX,
        offY: m.offY,
      });
    case 'threshold':
      return () => 0.5;
    default:
      return null;
  }
}

/**
 * Dithers an RGB float image (0..255) to RGBA bytes using palette `q`.
 */
export function dither(src: Float32Array, w: number, h: number, q: Quantizer, s: DitherSettings, m: Motion = STILL): Uint8ClampedArray {
  const p = algorithmParams(s);
  m = effectiveMotion(s, m);
  if (s.algorithm === 'cmyk') return cmykHalftone(src, w, h, p, m);
  if (s.algorithm === 'ascii')
    return asciiArt(src, w, h, q, {
      scale: num(p, 'scale', 1) * m.scaleMul,
      charset: str(p, 'charset', 'ascii'),
      chars: str(p, 'chars', ' .:-=+*#%@'),
      text: str(p, 'text', 'BACKBRUSH '),
      color: str(p, 'color', 'mono') === 'color' ? 'color' : 'mono',
      invert: bool(p, 'invert', false),
      linear: s.linear,
      diffuse: bool(p, 'diffuse', true),
    });

  const n = q.n;
  const bias = clamp(s.bias + m.biasOffset, -1, 1);
  const spread = s.spread;
  const ramp = s.colorMode === 'ramp';
  const indices = new Uint8Array(w * h);
  const thr = thresholdFor(s.algorithm, p, w, h, m);

  const coord = rampCoordFn(n, s.linear);
  const lin = s.linear && !ramp ? linearize(src) : null;
  if (thr) {
    const jitter = m.jitter;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        let t = s.algorithm === 'threshold' ? 0.5 : 0.5 + (thr(x, y) - 0.5) * spread;
        if (jitter > 0) t += (hash2(x, y, m.seed) - 0.5) * jitter;
        if (ramp) {
          const v = coord(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]);
          const base = Math.floor(v);
          const frac = v - base;
          const k = base >= n - 1 ? n - 1 : frac > t - bias ? base + 1 : base;
          indices[i] = q.lumaOrder[k];
        } else if (lin) {
          const off = (q.spacingLinear * (0.5 - t + bias)) / 255;
          indices[i] = q.nearest(fromLinear(lin[i * 3] + off), fromLinear(lin[i * 3 + 1] + off), fromLinear(lin[i * 3 + 2] + off));
        } else {
          const off = q.spacing * (0.5 - t + bias);
          indices[i] = q.nearest(src[i * 3] + off, src[i * 3 + 1] + off, src[i * 3 + 2] + off);
        }
      }
    }
  } else {
    const target = ramp ? rampTarget(src, w, h, q.n, coord, bias, m) : lin ? linearTarget(lin, q, bias, m) : rgbTarget(src, q, bias, m);
    const idx =
      s.algorithm === 'riemersma'
        ? riemersma(target, w, h, { strength: spread, history: num(p, 'history', 16), decay: num(p, 'decay', 0.0625) })
        : diffuse(target, w, h, KERNELS[s.algorithm] ?? KERNELS['floyd-steinberg'], { serpentine: s.serpentine, strength: spread });
    if (ramp) for (let i = 0; i < idx.length; i++) indices[i] = q.lumaOrder[idx[i]];
    else indices.set(idx);
  }

  const out = new Uint8ClampedArray(w * h * 4);
  const pal = q.rgb;
  for (let i = 0; i < indices.length; i++) {
    const k = indices[i] * 3;
    out[i * 4] = pal[k];
    out[i * 4 + 1] = pal[k + 1];
    out[i * 4 + 2] = pal[k + 2];
    out[i * 4 + 3] = 255;
  }
  return out;
}

type RampCoord = (r: number, g: number, b: number) => number;

/**
 * Position of a colour on the palette ramp, 0..n-1. Ramp stops are evenly spaced
 * grey levels. In linear mode the position *within* a segment is measured in linear
 * light, so a 50/50 mix of two stops reproduces their mean luminance.
 */
function rampCoordFn(n: number, linear: boolean): RampCoord {
  const scale = Math.max(1, n - 1);
  if (!linear || n < 2) return (r, g, b) => clamp((luma(r, g, b) / 255) * scale, 0, scale);
  const stops = Float32Array.from({ length: n }, (_, k) => toLinear((k / scale) * 255));
  return (r, g, b) => {
    const Y = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    const pos = clamp((fromLinear(Y) / 255) * scale, 0, scale);
    const seg = Math.min(n - 2, Math.floor(pos));
    return seg + clamp((Y - stops[seg]) / (stops[seg + 1] - stops[seg]), 0, 1);
  };
}

/** sRGB float buffer → linear light 0..1. */
function linearize(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = toLinear(src[i]);
  return out;
}

function rampTarget(src: Float32Array, w: number, h: number, n: number, coord: RampCoord, bias: number, m: Motion): DiffuseTarget {
  const buf = new Float32Array(w * h);
  for (let i = 0; i < buf.length; i++) buf[i] = coord(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]) + bias * 0.5;
  const jitter = m.jitter;
  return {
    ch: 1,
    buf,
    quantize(i, x, y, cur, out) {
      const v = clamp(buf[i], 0, n - 1);
      cur[0] = v;
      const j = jitter > 0 ? (hash2(x, y, m.seed) - 0.5) * jitter : 0;
      const k = clamp(Math.round(v + j), 0, n - 1);
      out[0] = k;
      return k;
    },
  };
}

/** Error diffusion in linear light: errors are measured in photons, not code values. */
function linearTarget(lin: Float32Array, q: Quantizer, bias: number, m: Motion): DiffuseTarget {
  const buf = new Float32Array(lin.length);
  const off = (bias * q.spacingLinear * 0.5) / 255;
  for (let i = 0; i < lin.length; i++) buf[i] = lin[i] * 255 + off * 255;
  const pal = q.lin;
  const jitter = m.jitter * q.spacingLinear;
  return {
    ch: 3,
    buf,
    quantize(i, x, y, cur, out) {
      const r = clamp(buf[i * 3], 0, 255);
      const g = clamp(buf[i * 3 + 1], 0, 255);
      const b = clamp(buf[i * 3 + 2], 0, 255);
      cur[0] = r;
      cur[1] = g;
      cur[2] = b;
      const j = jitter > 0 ? (hash2(x, y, m.seed) - 0.5) * jitter : 0;
      const k = q.nearest(fromLinear((r + j) / 255), fromLinear((g + j) / 255), fromLinear((b + j) / 255));
      out[0] = pal[k * 3];
      out[1] = pal[k * 3 + 1];
      out[2] = pal[k * 3 + 2];
      return k;
    },
  };
}

function rgbTarget(src: Float32Array, q: Quantizer, bias: number, m: Motion): DiffuseTarget {
  const buf = src.slice();
  const off = bias * q.spacing * 0.5;
  if (off !== 0) for (let i = 0; i < buf.length; i++) buf[i] += off;
  const pal = q.rgb;
  const jitter = m.jitter * q.spacing;
  return {
    ch: 3,
    buf,
    quantize(i, x, y, cur, out) {
      const r = clamp(buf[i * 3], 0, 255);
      const g = clamp(buf[i * 3 + 1], 0, 255);
      const b = clamp(buf[i * 3 + 2], 0, 255);
      cur[0] = r;
      cur[1] = g;
      cur[2] = b;
      const j = jitter > 0 ? (hash2(x, y, m.seed) - 0.5) * jitter : 0;
      const k = q.nearest(r + j, g + j, b + j);
      out[0] = pal[k * 3];
      out[1] = pal[k * 3 + 1];
      out[2] = pal[k * 3 + 2];
      return k;
    },
  };
}

const ink = (r: number, g: number, b: number) => [r / 255, g / 255, b / 255];
const INK_C = ink(0, 160, 228);
const INK_M = ink(230, 0, 126);
const INK_Y = ink(255, 236, 0);
const INK_K = ink(30, 28, 30);

/** Four rotated screens (C, M, Y, K) composited subtractively. */
function cmykHalftone(src: Float32Array, w: number, h: number, p: Params, m: Motion): Uint8ClampedArray {
  const scale = num(p, 'scale', 8) * m.scaleMul;
  const rot = num(p, 'angle', 0) + m.angle;
  const shape = str(p, 'shape', 'dots') as PatternKind;
  const gcr = num(p, 'gcr', 1);
  const paper = bool(p, 'paper', false) ? [246, 240, 226] : [255, 255, 255];
  const screens = [15, 75, 0, 45].map((a, i) =>
    patternFn(shape, { scale, angle: a + rot, width: w, height: h, offX: m.offX + i * 0.37, offY: m.offY }),
  );
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const r = src[i * 3] / 255;
      const g = src[i * 3 + 1] / 255;
      const b = src[i * 3 + 2] / 255;
      const k = (1 - Math.max(r, g, b)) * gcr;
      const d = 1 - k || 1;
      const c = (1 - r - k) / d;
      const mm = (1 - g - k) / d;
      const yy = (1 - b - k) / d;
      const j = m.jitter > 0 ? (hash2(x, y, m.seed) - 0.5) * m.jitter : 0;
      // ink is laid where coverage exceeds (1 - threshold): high thresholds ink first
      const inkC = c > 1 - screens[0](x, y) + j ? 1 : 0;
      const inkM = mm > 1 - screens[1](x, y) + j ? 1 : 0;
      const inkY = yy > 1 - screens[2](x, y) + j ? 1 : 0;
      const inkK = k > 1 - screens[3](x, y) + j ? 1 : 0;
      let or = paper[0];
      let og = paper[1];
      let ob = paper[2];
      if (inkC) (or *= INK_C[0]), (og *= INK_C[1]), (ob *= INK_C[2]);
      if (inkM) (or *= INK_M[0]), (og *= INK_M[1]), (ob *= INK_M[2]);
      if (inkY) (or *= INK_Y[0]), (og *= INK_Y[1]), (ob *= INK_Y[2]);
      if (inkK) (or *= INK_K[0]), (og *= INK_K[1]), (ob *= INK_K[2]);
      out[i * 4] = or;
      out[i * 4 + 1] = og;
      out[i * 4 + 2] = ob;
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}
