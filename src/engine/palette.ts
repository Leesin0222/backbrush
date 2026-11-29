import { clamp255, hexToRgb, luma, oklabToRgb, rgbToHex, rgbToOklab, toLinear, type RGB } from './color';
import { mulberry32 } from './random';

/** 'linear' compares in linear-light RGB; used for gamma-correct dithering. */
export type DistanceMode = 'rgb' | 'redmean' | 'oklab' | 'linear';

export interface NamedPalette {
  id: string;
  name: string;
  colors: string[];
}

export const BUILTIN_PALETTES: NamedPalette[] = [
  { id: 'mono', name: '1-bit Mono', colors: ['#000000', '#ffffff'] },
  { id: 'ink', name: 'Paper & Ink', colors: ['#1b1a1f', '#f1ece0'] },
  { id: 'gray4', name: 'Grayscale 4', colors: ['#000000', '#555555', '#aaaaaa', '#ffffff'] },
  { id: 'gray8', name: 'Grayscale 8', colors: ['#000000', '#242424', '#494949', '#6d6d6d', '#929292', '#b6b6b6', '#dbdbdb', '#ffffff'] },
  { id: 'lcd', name: 'Pea Soup LCD', colors: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'] },
  { id: 'pocket', name: 'Pocket Gray', colors: ['#2a2d24', '#555b48', '#9aa18a', '#c5cab0'] },
  { id: 'amber', name: 'Amber CRT', colors: ['#120800', '#5c3300', '#c27400', '#ffb000'] },
  { id: 'phosphor', name: 'Phosphor Green', colors: ['#020a02', '#0b3d12', '#1f8f2e', '#5cff6e'] },
  { id: 'cyan', name: 'Cyanotype', colors: ['#0c2b4b', '#2f5f8a', '#a9c3d8', '#f1f5f7'] },
  { id: 'riso', name: 'Riso Duo', colors: ['#1d3c8f', '#ff4f9a', '#f6f1e6'] },
  { id: 'thermal', name: 'Thermal', colors: ['#000000', '#3b0f70', '#8c2981', '#de4968', '#fe9f6d', '#fcfdbf'] },
  { id: 'vapor', name: 'Vapor Sunset', colors: ['#1a0b2e', '#4c1d6b', '#d1388f', '#ff8f6b', '#ffe29a', '#5ad1e6'] },
  { id: 'cga1', name: 'CGA Hi 1', colors: ['#000000', '#55ffff', '#ff55ff', '#ffffff'] },
  { id: 'cga2', name: 'CGA Hi 2', colors: ['#000000', '#55ff55', '#ff5555', '#ffff55'] },
  { id: 'rgb8', name: '3-bit RGB', colors: ['#000000', '#0000ff', '#ff0000', '#ff00ff', '#00ff00', '#00ffff', '#ffff00', '#ffffff'] },
  {
    id: 'ega',
    name: 'EGA 16',
    colors: [
      '#000000', '#0000aa', '#00aa00', '#00aaaa', '#aa0000', '#aa00aa', '#aa5500', '#aaaaaa',
      '#555555', '#5555ff', '#55ff55', '#55ffff', '#ff5555', '#ff55ff', '#ffff55', '#ffffff',
    ],
  },
  { id: 'blood', name: 'Blood Moon', colors: ['#0d0208', '#4a0a12', '#a3161a', '#f2e6d8'] },
  { id: 'mint', name: 'Mint Print', colors: ['#16302b', '#3e8e7e', '#c8e6c9', '#fbfff1'] },
];

/**
 * Maps arbitrary colours to the nearest palette entry. Lookups are memoised
 * on a 6-bit-per-channel grid, so repeated queries are O(1).
 */
export class Quantizer {
  readonly n: number;
  readonly rgb: Float32Array;
  /** Palette in linear light, scaled to 0..255. */
  readonly lin: Float32Array;
  readonly mode: DistanceMode;
  /** Palette indices sorted dark → light. */
  readonly lumaOrder: Int32Array;
  /** Luma (0..255) of each palette entry, in `lumaOrder` order. */
  readonly lumaLevels: Float32Array;
  /** Average distance from a colour to its nearest neighbour in the palette, in per-channel units. */
  readonly spacing: number;
  /** Same as `spacing`, measured in linear light (0..255 scale). */
  readonly spacingLinear: number;
  private readonly lab: Float32Array;
  private readonly cache: Int16Array;
  private linCache: Int16Array | null = null;

  constructor(colors: RGB[], mode: DistanceMode = 'rgb') {
    if (colors.length === 0) colors = [[0, 0, 0], [255, 255, 255]];
    this.n = Math.min(colors.length, 256);
    this.mode = mode;
    this.rgb = new Float32Array(this.n * 3);
    this.lab = new Float32Array(this.n * 3);
    this.lin = new Float32Array(this.n * 3);
    for (let i = 0; i < this.n; i++) {
      const [r, g, b] = colors[i];
      this.rgb.set([r, g, b], i * 3);
      this.lin.set([toLinear(r) * 255, toLinear(g) * 255, toLinear(b) * 255], i * 3);
      this.lab.set(rgbToOklab(r, g, b), i * 3);
    }
    const order = Array.from({ length: this.n }, (_, i) => i).sort(
      (a, b) => this.lumaOf(a) - this.lumaOf(b),
    );
    this.lumaOrder = Int32Array.from(order);
    this.lumaLevels = Float32Array.from(order.map((i) => this.lumaOf(i)));
    this.cache = new Int16Array(1 << 18).fill(-1);
    this.spacing = this.computeSpacing(this.rgb);
    this.spacingLinear = this.computeSpacing(this.lin);
  }

  /** OKLab coordinates of palette entry `i`. */
  labOf(i: number): [number, number, number] {
    return [this.lab[i * 3], this.lab[i * 3 + 1], this.lab[i * 3 + 2]];
  }

  private lumaOf(i: number): number {
    return luma(this.rgb[i * 3], this.rgb[i * 3 + 1], this.rgb[i * 3 + 2]);
  }

  private computeSpacing(p: Float32Array): number {
    if (this.n < 2) return 255;
    let total = 0;
    for (let i = 0; i < this.n; i++) {
      let best = Infinity;
      for (let j = 0; j < this.n; j++) {
        if (i === j) continue;
        const dr = p[i * 3] - p[j * 3];
        const dg = p[i * 3 + 1] - p[j * 3 + 1];
        const db = p[i * 3 + 2] - p[j * 3 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d > 0 && d < best) best = d;
      }
      total += Number.isFinite(best) ? Math.sqrt(best) : 0;
    }
    return Math.max(8, total / this.n / Math.sqrt(3));
  }

  /** Nearest palette index for a colour (values may be out of range). */
  nearest(r: number, g: number, b: number): number {
    const qr = clamp255(r) >> 2;
    const qg = clamp255(g) >> 2;
    const qb = clamp255(b) >> 2;
    const key = (qr << 12) | (qg << 6) | qb;
    const hit = this.cache[key];
    if (hit >= 0) return hit;
    const idx = this.nearestExact((qr << 2) + 2, (qg << 2) + 2, (qb << 2) + 2);
    this.cache[key] = idx;
    return idx;
  }

  /**
   * Nearest entry for a colour given in linear light (0..1 per channel), by linear
   * RGB distance. Memoised on a square-root grid (64 steps per channel), which keeps
   * dark tones as finely resolved as the sRGB cache does. Mirrored in the GPU shader.
   */
  nearestLin(r: number, g: number, b: number): number {
    const cache = (this.linCache ??= new Int16Array(1 << 18).fill(-1));
    const kr = r <= 0 ? 0 : r >= 1 ? 63 : (Math.sqrt(r) * 63 + 0.5) | 0;
    const kg = g <= 0 ? 0 : g >= 1 ? 63 : (Math.sqrt(g) * 63 + 0.5) | 0;
    const kb = b <= 0 ? 0 : b >= 1 ? 63 : (Math.sqrt(b) * 63 + 0.5) | 0;
    const key = (kr << 12) | (kg << 6) | kb;
    const hit = cache[key];
    if (hit >= 0) return hit;
    const cr = ((kr * kr) / 3969) * 255;
    const cg = ((kg * kg) / 3969) * 255;
    const cb = ((kb * kb) / 3969) * 255;
    const p = this.lin;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < this.n; i++) {
      const dr = cr - p[i * 3];
      const dg = cg - p[i * 3 + 1];
      const db = cb - p[i * 3 + 2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    cache[key] = best;
    return best;
  }

  nearestExact(r: number, g: number, b: number): number {
    const p = this.rgb;
    let best = 0;
    let bestD = Infinity;
    if (this.mode === 'oklab') {
      const [L, A, B] = rgbToOklab(r, g, b);
      const q = this.lab;
      for (let i = 0; i < this.n; i++) {
        const dl = L - q[i * 3];
        const da = A - q[i * 3 + 1];
        const db = B - q[i * 3 + 2];
        const d = dl * dl + da * da + db * db;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    }
    if (this.mode === 'linear') {
      const q = this.lin;
      const lr = toLinear(r) * 255;
      const lg = toLinear(g) * 255;
      const lb = toLinear(b) * 255;
      for (let i = 0; i < this.n; i++) {
        const dr = lr - q[i * 3];
        const dg = lg - q[i * 3 + 1];
        const db = lb - q[i * 3 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    }
    const redmean = this.mode === 'redmean';
    for (let i = 0; i < this.n; i++) {
      const pr = p[i * 3];
      const dr = r - pr;
      const dg = g - p[i * 3 + 1];
      const db = b - p[i * 3 + 2];
      let d: number;
      if (redmean) {
        const rm = (r + pr) * 0.5;
        d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
      } else {
        d = dr * dr + dg * dg + db * db;
      }
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }
}

/** Parses hex lists (.hex/.txt, comma or newline separated) and GIMP .gpl files. */
export function parsePalette(text: string): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  const isGpl = /^\s*GIMP Palette/i.test(text);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (isGpl) {
      const m = line.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/);
      if (m) out.push(rgbToHex([+m[1], +m[2], +m[3]]));
      continue;
    }
    const hexes = line.match(/#?\b[0-9a-f]{6}\b/gi);
    if (hexes) for (const h of hexes) out.push('#' + h.replace('#', '').toLowerCase());
  }
  return out.slice(0, 256);
}

export function paletteToHexFile(colors: string[]): string {
  return colors.map((c) => c.replace('#', '').toLowerCase()).join('\n') + '\n';
}

/**
 * Extracts `k` representative colours from RGBA pixels using k-means++ in OKLab.
 * Result is sorted dark → light.
 */
export function extractPalette(data: Uint8ClampedArray, k: number, seed = 1): string[] {
  const total = data.length >> 2;
  const sampleCount = Math.min(total, 24000);
  const step = total / sampleCount;
  const pts = new Float32Array(sampleCount * 3);
  for (let i = 0; i < sampleCount; i++) {
    const p = Math.floor(i * step) << 2;
    pts.set(rgbToOklab(data[p], data[p + 1], data[p + 2]), i * 3);
  }
  k = Math.max(1, Math.min(k, sampleCount));
  const rand = mulberry32(seed);
  const centers = new Float32Array(k * 3);
  const dist = new Float32Array(sampleCount).fill(Infinity);

  // k-means++ seeding
  let first = Math.floor(rand() * sampleCount);
  centers.set(pts.subarray(first * 3, first * 3 + 3), 0);
  for (let c = 1; c < k; c++) {
    let sum = 0;
    for (let i = 0; i < sampleCount; i++) {
      const d = sq(pts, i, centers, c - 1);
      if (d < dist[i]) dist[i] = d;
      sum += dist[i];
    }
    let target = rand() * sum;
    let pick = 0;
    for (let i = 0; i < sampleCount; i++) {
      target -= dist[i];
      if (target <= 0) {
        pick = i;
        break;
      }
    }
    centers.set(pts.subarray(pick * 3, pick * 3 + 3), c * 3);
  }

  const assign = new Int32Array(sampleCount);
  const sums = new Float64Array(k * 3);
  const counts = new Int32Array(k);
  for (let iter = 0; iter < 16; iter++) {
    sums.fill(0);
    counts.fill(0);
    let moved = 0;
    for (let i = 0; i < sampleCount; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = sq(pts, i, centers, c);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assign[i] !== best) moved++;
      assign[i] = best;
      counts[best]++;
      sums[best * 3] += pts[i * 3];
      sums[best * 3 + 1] += pts[i * 3 + 1];
      sums[best * 3 + 2] += pts[i * 3 + 2];
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;
      centers[c * 3] = sums[c * 3] / counts[c];
      centers[c * 3 + 1] = sums[c * 3 + 1] / counts[c];
      centers[c * 3 + 2] = sums[c * 3 + 2] / counts[c];
    }
    if (iter > 0 && moved === 0) break;
  }

  const colors: { hex: string; L: number }[] = [];
  const seen = new Set<string>();
  for (let c = 0; c < k; c++) {
    const hex = rgbToHex(oklabToRgb(centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]));
    if (seen.has(hex)) continue;
    seen.add(hex);
    colors.push({ hex, L: centers[c * 3] });
  }
  return colors.sort((a, b) => a.L - b.L).map((c) => c.hex);
}

function sq(a: Float32Array, i: number, b: Float32Array, j: number): number {
  const d0 = a[i * 3] - b[j * 3];
  const d1 = a[i * 3 + 1] - b[j * 3 + 1];
  const d2 = a[i * 3 + 2] - b[j * 3 + 2];
  return d0 * d0 + d1 * d1 + d2 * d2;
}

export function sortByLuma(colors: string[]): string[] {
  return [...colors].sort((a, b) => luma(...hexToRgb(a)) - luma(...hexToRgb(b)));
}

const quantizerCache = new Map<string, Quantizer>();

/** Memoised quantizer per (palette, distance mode). */
export function getQuantizer(colors: string[], mode: DistanceMode): Quantizer {
  const key = mode + ':' + colors.join(',');
  let q = quantizerCache.get(key);
  if (!q) {
    if (quantizerCache.size > 16) quantizerCache.clear();
    q = new Quantizer(colors.map(hexToRgb), mode);
    quantizerCache.set(key, q);
  }
  return q;
}

/** `n` colours evenly interpolated through `stops` in OKLab (perceptually even steps). */
export function gradientPalette(stops: string[], n: number): string[] {
  const pts = stops.map((h) => rgbToOklab(...hexToRgb(h)));
  if (pts.length === 0) return [];
  if (pts.length === 1 || n <= 1) return [rgbToHex(oklabToRgb(...pts[0]))];
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * (pts.length - 1);
    const k = Math.min(pts.length - 2, Math.floor(t));
    const f = t - k;
    const [a, b] = [pts[k], pts[k + 1]];
    out.push(rgbToHex(oklabToRgb(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f)));
  }
  return out;
}

/** Extracts a Lospec slug from a slug or palette URL. */
export function lospecSlug(input: string): string | null {
  const s = input.trim().toLowerCase();
  const m = s.match(/lospec\.com\/palette-list\/([a-z0-9-]+)/) ?? s.match(/^([a-z0-9]+(?:-[a-z0-9]+)*)$/);
  return m ? m[1].replace(/\.json$/, '') : null;
}
