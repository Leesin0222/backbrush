import { boxBlur } from './blur';
import { luma } from './color';

export interface Adjust {
  brightness: number; // -1..1
  contrast: number; // -1..1
  gamma: number; // 0.2..3
  saturation: number; // 0..2
  hue: number; // -180..180 degrees
  blackPoint: number; // 0..1
  whitePoint: number; // 0..1
  blur: number; // px
  sharpen: number; // 0..3
  invert: boolean;
}

export const DEFAULT_ADJUST: Adjust = {
  brightness: 0,
  contrast: 0,
  gamma: 1,
  saturation: 1,
  hue: 0,
  blackPoint: 0,
  whitePoint: 1,
  blur: 0,
  sharpen: 0,
  invert: false,
};

/**
 * Converts RGBA bytes to an RGB float buffer (0..255) with tone adjustments applied.
 * Transparent pixels are composited over white.
 */
export function applyAdjustments(src: Uint8ClampedArray, w: number, h: number, a: Adjust): Float32Array {
  const n = w * h;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const al = src[i * 4 + 3] / 255;
    const bg = 255 * (1 - al);
    out[i * 3] = src[i * 4] * al + bg;
    out[i * 3 + 1] = src[i * 4 + 1] * al + bg;
    out[i * 3 + 2] = src[i * 4 + 2] * al + bg;
  }

  if (a.blur > 0) boxBlur(out, w, h, 3, a.blur);
  if (a.sharpen > 0) {
    const soft = out.slice();
    boxBlur(soft, w, h, 3, 1, 2);
    for (let i = 0; i < out.length; i++) out[i] += (out[i] - soft[i]) * a.sharpen;
  }

  const bp = a.blackPoint * 255;
  const wp = Math.max(bp + 1, a.whitePoint * 255);
  const levelScale = 255 / (wp - bp);
  const bright = a.brightness * 255;
  const cf = Math.tan(((Math.max(-0.999, Math.min(0.999, a.contrast)) + 1) * Math.PI) / 4);
  const invGamma = 1 / Math.max(0.01, a.gamma);
  const sat = a.saturation;
  const doHue = a.hue !== 0;
  const hueM = doHue ? hueMatrix(a.hue) : null;
  const needLevels = bp !== 0 || wp !== 255;

  for (let i = 0; i < n; i++) {
    let r = out[i * 3];
    let g = out[i * 3 + 1];
    let b = out[i * 3 + 2];
    if (needLevels) {
      r = (r - bp) * levelScale;
      g = (g - bp) * levelScale;
      b = (b - bp) * levelScale;
    }
    if (hueM) {
      const nr = hueM[0] * r + hueM[1] * g + hueM[2] * b;
      const ng = hueM[3] * r + hueM[4] * g + hueM[5] * b;
      const nb = hueM[6] * r + hueM[7] * g + hueM[8] * b;
      r = nr;
      g = ng;
      b = nb;
    }
    if (sat !== 1) {
      const l = luma(r, g, b);
      r = l + (r - l) * sat;
      g = l + (g - l) * sat;
      b = l + (b - l) * sat;
    }
    r = (r - 128) * cf + 128 + bright;
    g = (g - 128) * cf + 128 + bright;
    b = (b - 128) * cf + 128 + bright;
    if (invGamma !== 1) {
      r = 255 * Math.pow(Math.max(0, r) / 255, invGamma);
      g = 255 * Math.pow(Math.max(0, g) / 255, invGamma);
      b = 255 * Math.pow(Math.max(0, b) / 255, invGamma);
    }
    if (a.invert) {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    }
    out[i * 3] = r < 0 ? 0 : r > 255 ? 255 : r;
    out[i * 3 + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    out[i * 3 + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
  return out;
}

/** Luminance-preserving hue rotation matrix. */
function hueMatrix(deg: number): number[] {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
}
