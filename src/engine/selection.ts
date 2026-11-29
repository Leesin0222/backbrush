import { luma, rgbToOklab } from './color';

/**
 * Selection helpers for masks. All work on RGBA pixels and return one byte per pixel
 * (255 = selected), so they run the same in the browser and in tests.
 */

/**
 * Magic wand: the contiguous region around (x, y) whose colours are within `tolerance`
 * (0..1, in OKLab distance) of the clicked pixel.
 */
export function floodSelect(rgba: Uint8ClampedArray, w: number, h: number, x: number, y: number, tolerance: number): Uint8Array {
  const out = new Uint8Array(w * h);
  x = Math.max(0, Math.min(w - 1, Math.round(x)));
  y = Math.max(0, Math.min(h - 1, Math.round(y)));
  const lab = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) lab.set(rgbToOklab(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]), i * 3);
  const seed = (y * w + x) * 3;
  const [L, A, B] = [lab[seed], lab[seed + 1], lab[seed + 2]];
  // OKLab distances run roughly 0..1 between black and white
  const max = Math.max(1e-6, tolerance) ** 2;
  const close = (i: number) => {
    const dl = lab[i * 3] - L;
    const da = lab[i * 3 + 1] - A;
    const db = lab[i * 3 + 2] - B;
    return dl * dl + da * da + db * db <= max;
  };
  const stack = new Int32Array(w * h);
  let top = 0;
  stack[top++] = y * w + x;
  out[y * w + x] = 255;
  while (top > 0) {
    const i = stack[--top];
    const px = i % w;
    const py = (i / w) | 0;
    const visit = (j: number) => {
      if (out[j] || !close(j)) return;
      out[j] = 255;
      stack[top++] = j;
    };
    if (px > 0) visit(i - 1);
    if (px < w - 1) visit(i + 1);
    if (py > 0) visit(i - w);
    if (py < h - 1) visit(i + w);
  }
  return out;
}

/** Pixels whose brightness is within [low, high] (0..1), with a soft `edge` falloff. */
export function lumaSelect(rgba: Uint8ClampedArray, w: number, h: number, low: number, high: number, edge = 0.04): Uint8Array {
  const out = new Uint8Array(w * h);
  const e = Math.max(1e-6, edge);
  for (let i = 0; i < w * h; i++) {
    const l = luma(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]) / 255;
    const inside = Math.min((l - low) / e + 1, (high - l) / e + 1);
    out[i] = Math.round(Math.max(0, Math.min(1, inside)) * 255);
  }
  return out;
}
