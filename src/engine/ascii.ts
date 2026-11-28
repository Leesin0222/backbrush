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

export const CHARSETS: Record<string, { label: string; glyphs?: () => Bitmap[] }> = {
  ascii: { label: 'ASCII  .:-=+*#%@', glyphs: () => [' ', '.', ':', '-', '=', '+', '*', 'o', 'x', '%', '#', '@'].map((c) => parse(G[c])) },
  blocks: { label: 'Blocks ░▒▓█', glyphs: () => [0, 0.25, 0.5, 0.75, 1].map(shade) },
  binary: { label: 'Binary 0 1', glyphs: () => [' ', '1', '0'].map((c) => parse(G[c])) },
  matrix: { label: 'Dense MW#@', glyphs: () => [' ', '.', ':', '+', 'x', '#', 'M', 'W', '@'].map((c) => parse(G[c])) },
  custom: { label: 'Custom characters' },
  text: { label: 'Text portrait' },
};

/** Rasterises one character into a size×size 0/1 bitmap. Provided by the host (OffscreenCanvas in the worker). */
export type GlyphRasterizer = (ch: string, size: number) => Uint8Array;

let rasterizer: GlyphRasterizer | null = null;
export function setGlyphRasterizer(fn: GlyphRasterizer | null): void {
  rasterizer = fn;
  rasterCache.clear();
}

interface Glyph {
  bits: Uint8Array;
  /** Bitmap side length (8 for the built-in font, the cell size for rasterised text). */
  size: number;
  coverage: number;
}

const builtinCache = new Map<string, Glyph[]>();
function builtinGlyphs(charset: string): Glyph[] {
  let g = builtinCache.get(charset);
  if (!g) {
    const make = (CHARSETS[charset] ?? CHARSETS.ascii).glyphs ?? CHARSETS.ascii.glyphs!;
    g = normalise(make().map((bits) => ({ bits, size: 8, coverage: 0 })));
    builtinCache.set(charset, g);
  }
  return g;
}

const rasterCache = new Map<string, Glyph>();
function rasterGlyph(ch: string, size: number): Glyph {
  const key = `${size}:${ch}`;
  let g = rasterCache.get(key);
  if (!g) {
    let bits: Uint8Array;
    if (rasterizer) bits = rasterizer(ch, size);
    else {
      // no font engine available: fall back to the closest built-in glyph, scaled
      const fallback = G[ch] ?? G[ch.toLowerCase()] ?? (ch.trim() ? G['#'] : G[' ']);
      const small = parse(fallback);
      bits = new Uint8Array(size * size);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) bits[y * size + x] = small[((y * 8) / size | 0) * 8 + ((x * 8) / size | 0)];
    }
    g = { bits, size, coverage: bits.reduce((a, b) => a + b, 0) / (size * size) };
    if (rasterCache.size > 2000) rasterCache.clear();
    rasterCache.set(key, g);
  }
  return g;
}

/** Rescale coverages to 0..1 so the lightest and densest glyphs span the full tone range. */
function normalise(list: Glyph[]): Glyph[] {
  const cov = list.map((g) => g.bits.reduce((a, b) => a + b, 0) / g.bits.length);
  const lo = Math.min(...cov);
  const hi = Math.max(...cov);
  const span = hi - lo || 1;
  return list.map((g, i) => ({ ...g, coverage: (cov[i] - lo) / span })).sort((a, b) => a.coverage - b.coverage);
}

export interface AsciiOptions {
  /** Glyph pixel size multiplier (cell = 8 × scale). */
  scale: number;
  charset: string;
  /** Characters for the 'custom' charset (ordered by ink automatically). */
  chars?: string;
  /** Text written cell by cell in the 'text' charset. */
  text?: string;
  /** 'mono': lightest ink on darkest paper. 'color': each glyph takes the nearest palette colour. */
  color: 'mono' | 'color';
  invert: boolean;
  linear: boolean;
  /** Diffuse tone error between cells for smoother gradients. */
  diffuse: boolean;
}

/** Renders the image as text: one glyph per cell, chosen (or shaded) to match the cell's tone. */
export function asciiArt(src: Float32Array, w: number, h: number, q: Quantizer, o: AsciiOptions): Uint8ClampedArray {
  const scale = Math.max(1, Math.round(o.scale));
  const cell = 8 * scale;
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);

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

  // Each cell gets a glyph and an ink palette index (−1 = blank cell).
  const glyphOf: Glyph[] = new Array(cols * rows);
  const inkOf = new Int32Array(cols * rows).fill(-1);
  const diffuseErr = (cx: number, cy: number, err: number) => {
    if (!o.diffuse) return;
    const add = (dx: number, dy: number, f: number) => {
      const nx = cx + dx, ny = cy + dy;
      if (nx >= 0 && nx < cols && ny < rows) tone[ny * cols + nx] += err * f;
    };
    add(1, 0, 7 / 16);
    add(-1, 1, 3 / 16);
    add(0, 1, 5 / 16);
    add(1, 1, 1 / 16);
  };

  if (o.charset === 'text') {
    // typographic portrait: the text runs through the cells; tone picks the ink level
    const chars = [...(o.text || 'BACKBRUSH ')];
    const order = q.lumaOrder;
    const levels = q.n - 1;
    let k = 0;
    for (let cy = 0; cy < rows; cy++)
      for (let cx = 0; cx < cols; cx++, k++) {
        const c = cy * cols + cx;
        const v = Math.min(1, Math.max(0, tone[c]));
        const want = o.invert ? 1 - v : v;
        const level = Math.round(want * levels);
        diffuseErr(cx, cy, ((o.invert ? -1 : 1) * (want - level / levels)));
        glyphOf[c] = rasterGlyph(chars[k % chars.length], cell);
        if (level === 0) continue;
        const ramp = o.invert ? order[levels - level] : order[level];
        inkOf[c] = o.color === 'color' ? q.nearest(mean[c * 3], mean[c * 3 + 1], mean[c * 3 + 2]) : ramp;
        if (inkOf[c] === paper) inkOf[c] = inkDefault;
      }
  } else {
    const glyphs =
      o.charset === 'custom'
        ? normalise([...new Set([...(o.chars || ' .:-=+*#%@')])].map((ch) => rasterGlyph(ch, cell)))
        : builtinGlyphs(o.charset);
    for (let cy = 0; cy < rows; cy++)
      for (let cx = 0; cx < cols; cx++) {
        const c = cy * cols + cx;
        // ink coverage wanted: light ink on dark paper → coverage = tone
        const want = o.invert ? 1 - tone[c] : tone[c];
        let best = 0;
        for (let k = 1; k < glyphs.length; k++)
          if (Math.abs(glyphs[k].coverage - want) < Math.abs(glyphs[best].coverage - want)) best = k;
        glyphOf[c] = glyphs[best];
        diffuseErr(cx, cy, (o.invert ? -1 : 1) * (want - glyphs[best].coverage));
        let ink = o.color === 'color' ? q.nearest(mean[c * 3], mean[c * 3 + 1], mean[c * 3 + 2]) : inkDefault;
        if (ink === paper) ink = inkDefault; // keep glyphs readable against the paper
        inkOf[c] = ink;
      }
  }

  const out = new Uint8ClampedArray(w * h * 4);
  const pal = q.rgb;
  for (let y = 0; y < h; y++) {
    const cy = (y / cell) | 0;
    const ly = y % cell;
    for (let x = 0; x < w; x++) {
      const c = cy * cols + ((x / cell) | 0);
      const g = glyphOf[c];
      let k = paper;
      if (inkOf[c] >= 0 && g.bits[((ly * g.size) / cell | 0) * g.size + (((x % cell) * g.size) / cell | 0)]) k = inkOf[c];
      const i = (y * w + x) * 4;
      out[i] = pal[k * 3];
      out[i + 1] = pal[k * 3 + 1];
      out[i + 2] = pal[k * 3 + 2];
      out[i + 3] = 255;
    }
  }
  return out;
}
