import { hexToRgb, luma } from './color';
import type { Frame } from './effects';

export interface Plate {
  color: string;
  frame: Frame;
}

/**
 * Print separations (Risograph, screen printing): one black-on-white plate per
 * palette colour, black where the pixel's nearest colour (plain RGB distance)
 * is that ink. Pixels with alpha < 128 carry no ink. With `skipLightest`
 * (default) the lightest colour by luma is treated as the paper and gets no
 * plate. Plates keep the order of `colors`.
 */
export function splitPlates(frame: Frame, colors: string[], o: { skipLightest?: boolean } = {}): Plate[] {
  const rgb = colors.map(hexToRgb);
  const n = frame.width * frame.height;
  const src = frame.data;
  const nearest = new Int16Array(n).fill(-1);
  const cache = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    if (src[j + 3] < 128 || rgb.length === 0) continue;
    const key = (src[j] << 16) | (src[j + 1] << 8) | src[j + 2];
    let best = cache.get(key);
    if (best === undefined) {
      best = 0;
      let bestD = Infinity;
      for (let k = 0; k < rgb.length; k++) {
        const dr = src[j] - rgb[k][0];
        const dg = src[j + 1] - rgb[k][1];
        const db = src[j + 2] - rgb[k][2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      cache.set(key, best);
    }
    nearest[i] = best;
  }

  let paper = -1;
  if (o.skipLightest ?? true) {
    let top = -Infinity;
    rgb.forEach((c, k) => {
      const l = luma(...c);
      if (l > top) {
        top = l;
        paper = k;
      }
    });
  }

  const plates: Plate[] = [];
  rgb.forEach((_, k) => {
    if (k === paper) return;
    const data = new Uint8ClampedArray(n * 4).fill(255);
    for (let i = 0; i < n; i++) {
      if (nearest[i] !== k) continue;
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 0;
    }
    plates.push({ color: colors[k], frame: { width: frame.width, height: frame.height, data } });
  });
  return plates;
}
