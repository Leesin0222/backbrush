import { luma, toLinear } from './color';
import type { Quantizer } from './palette';

/** 8×8 glyphs: '#' is ink. Kept as a built-in bitmap font so output is identical everywhere. */
const G: Record<string, string> = {
  ' ': '........ ........ ........ ........ ........ ........ ........ ........',
  '.': '........ ........ ........ ........ ........ ...##... ...##... ........',
  ':': '........ ...##... ...##... ........ ........ ...##... ...##... ........',
  '-': '........ ........ ........ .######. ........ ........ ........ ........',
  '=': '........ ........ .######. ........ .######. ........ ........ ........',
  '+': '........ ...##... ...##... .######. .######. ...##... ...##... ........',
  '*': '........ .#.##.#. ..####.. .######. ..####.. .#.##.#. ........ ........',
  o: '........ ........ ..####.. .##..##. .##..##. .##..##. ..####.. ........',
  x: '........ .##..##. ..####.. ...##... ..####.. .##..##. ........ ........',
  '%': '.##...## .##..##. ....##.. ...##... ..##.... .##..##. ##...##. ........',
  '#': '..##.##. ..##.##. .####### ..##.##. .####### ..##.##. ..##.##. ........',
  '@': '..####.. .##..##. ##.####. ##.##.## ##.####. ##...... .##...#. ..#####.',
  '0': '..####.. .##..##. .##.###. .######. .###.##. .##..##. ..####.. ........',
  '1': '...##... ..###... .####... ...##... ...##... ...##... .######. ........',
  M: '##....## ###..### ######## ##.##.## ##....## ##....## ##....## ........',
  W: '##....## ##....## ##....## ##.##.## ######## ###..### ##....## ........',
};

type Bitmap = Uint8Array; // 64 entries, 1 = ink

function parse(rows: string): Bitmap {
  const out = new Uint8Array(64);
  rows.split(' ').forEach((row, y) => [...row].forEach((c, x) => (out[y * 8 + x] = c === '#' ? 1 : 0)));
  return out;
}

/** Procedural shade blocks: ordered fills at 0, 25, 50, 75, 100 %. */
function shade(level: number): Bitmap {
  const b4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const out = new Uint8Array(64);
  for (let i = 0; i < 64; i++) out[i] = b4[((i >> 3) % 4) * 4 + (i % 4)] < level * 16 ? 1 : 0;
  return out;
}

export const CHARSETS: Record<string, { label: string; glyphs: () => Bitmap[] }> = {
  ascii: { label: 'ASCII  .:-=+*#%@', glyphs: () => [' ', '.', ':', '-', '=', '+', '*', 'o', 'x', '%', '#', '@'].map((c) => parse(G[c])) },
  blocks: { label: 'Blocks ░▒▓█', glyphs: () => [0, 0.25, 0.5, 0.75, 1].map(shade) },
  binary: { label: 'Binary 0 1', glyphs: () => [' ', '1', '0'].map((c) => parse(G[c])) },
  matrix: { label: 'Dense MW#@', glyphs: () => [' ', '.', ':', '+', 'x', '#', 'M', 'W', '@'].map((c) => parse(G[c])) },
};

interface Glyph {
  bits: Bitmap;
  coverage: number;
}

const glyphCache = new Map<string, Glyph[]>();
function glyphsFor(charset: string): Glyph[] {
  let g = glyphCache.get(charset);
  if (!g) {
    const set = CHARSETS[charset] ?? CHARSETS.ascii;
    const raw = set.glyphs().map((bits) => ({ bits, coverage: bits.reduce((a, b) => a + b, 0) / 64 }));
    // normalise so the densest glyph stands for full tone (text never reaches 100 % ink)
    const max = Math.max(...raw.map((x) => x.coverage)) || 1;
    g = raw.map((x) => ({ bits: x.bits, coverage: x.coverage / max })).sort((a, b) => a.coverage - b.coverage);
    glyphCache.set(charset, g);
  }
  return g;
}

export interface AsciiOptions {
  /** Glyph pixel size multiplier (cell = 8 × scale). */
  scale: number;
  charset: string;
  /** 'mono': lightest ink on darkest paper. 'color': each glyph takes the nearest palette colour. */
  color: 'mono' | 'color';
  invert: boolean;
  linear: boolean;
  /** Diffuse tone error between cells for smoother gradients. */
  diffuse: boolean;
}

/** Renders the image as text: one glyph per cell, chosen to match the cell's tone. */
export function asciiArt(src: Float32Array, w: number, h: number, q: Quantizer, o: AsciiOptions): Uint8ClampedArray {
  const scale = Math.max(1, Math.round(o.scale));
  const cell = 8 * scale;
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  const glyphs = glyphsFor(o.charset);

  // per-cell tone (0 dark → 1 light) and mean colour
  const tone = new Float32Array(cols * rows);
  const mean = new Float32Array(cols * rows * 3);
  for (let cy = 0; cy < rows; cy++)
    for (let cx = 0; cx < cols; cx++) {
      let t = 0, r = 0, g = 0, b = 0, n = 0;
      for (let y = cy * cell; y < Math.min(h, (cy + 1) * cell); y++)
        for (let x = cx * cell; x < Math.min(w, (cx + 1) * cell); x++) {
          const i = (y * w + x) * 3;
          const L = luma(src[i], src[i + 1], src[i + 2]);
          t += o.linear ? toLinear(L) : L / 255;
          r += src[i];
          g += src[i + 1];
          b += src[i + 2];
          n++;
        }
      const c = cy * cols + cx;
      tone[c] = t / n;
      mean.set([r / n, g / n, b / n], c * 3);
    }

  const dark = q.lumaOrder[0];
  const light = q.lumaOrder[q.n - 1];
  const paper = o.invert ? light : dark;
  const inkDefault = o.invert ? dark : light;
  const choice = new Int32Array(cols * rows);
  for (let cy = 0; cy < rows; cy++)
    for (let cx = 0; cx < cols; cx++) {
      const c = cy * cols + cx;
      // ink coverage wanted: light ink on dark paper → coverage = tone
      const want = o.invert ? 1 - tone[c] : tone[c];
      let best = 0;
      for (let k = 1; k < glyphs.length; k++)
        if (Math.abs(glyphs[k].coverage - want) < Math.abs(glyphs[best].coverage - want)) best = k;
      choice[c] = best;
      if (o.diffuse) {
        const err = want - glyphs[best].coverage;
        const spread = (dx: number, dy: number, f: number) => {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || nx >= cols || ny >= rows) return;
          const j = ny * cols + nx;
          tone[j] += (o.invert ? -err : err) * f;
        };
        spread(1, 0, 7 / 16);
        spread(-1, 1, 3 / 16);
        spread(0, 1, 5 / 16);
        spread(1, 1, 1 / 16);
      }
    }

  const out = new Uint8ClampedArray(w * h * 4);
  const pal = q.rgb;
  for (let y = 0; y < h; y++) {
    const cy = (y / cell) | 0;
    const gy = ((y % cell) / scale) | 0;
    for (let x = 0; x < w; x++) {
      const cx = (x / cell) | 0;
      const c = cy * cols + cx;
      const bits = glyphs[choice[c]].bits;
      let k = paper;
      if (bits[gy * 8 + (((x % cell) / scale) | 0)]) {
        k = o.color === 'color' ? q.nearest(mean[c * 3], mean[c * 3 + 1], mean[c * 3 + 2]) : inkDefault;
        if (k === paper) k = inkDefault; // keep glyphs readable against the paper
      }
      const i = (y * w + x) * 4;
      out[i] = pal[k * 3];
      out[i + 1] = pal[k * 3 + 1];
      out[i + 2] = pal[k * 3 + 2];
      out[i + 3] = 255;
    }
  }
  return out;
}
