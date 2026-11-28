import type { Frame } from './effects';

/** Nearest-neighbour integer upscale. `evenSize` trims to even dimensions (H.264). */
export function upscale(f: Frame, s: number, evenSize = false): Frame {
  const scale = Math.max(1, Math.round(s));
  let w = f.width * scale;
  let h = f.height * scale;
  if (evenSize) {
    w = Math.max(2, w - (w % 2));
    h = Math.max(2, h - (h % 2));
  }
  if (scale === 1 && w === f.width && h === f.height) return f;
  const out = new Uint8ClampedArray(w * h * 4);
  const src = new Uint32Array(f.data.buffer, f.data.byteOffset, f.width * f.height);
  const dst = new Uint32Array(out.buffer);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(f.height - 1, (y / scale) | 0);
    for (let x = 0; x < w; x++) dst[y * w + x] = src[sy * f.width + Math.min(f.width - 1, (x / scale) | 0)];
  }
  return { width: w, height: h, data: out };
}

/** Composites RGBA over a solid colour (for formats without alpha). */
export function flatten(f: Frame, bg: [number, number, number]): Frame {
  const data = new Uint8ClampedArray(f.data);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    if (a === 1) continue;
    data[i] = data[i] * a + bg[0] * (1 - a);
    data[i + 1] = data[i + 1] * a + bg[1] * (1 - a);
    data[i + 2] = data[i + 2] * a + bg[2] * (1 - a);
    data[i + 3] = 255;
  }
  return { width: f.width, height: f.height, data };
}

export function hasTransparency(f: Frame): boolean {
  for (let i = 3; i < f.data.length; i += 4) if (f.data[i] < 255) return true;
  return false;
}
