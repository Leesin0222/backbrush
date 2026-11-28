import { hash2, mulberry32 } from './random';

/**
 * Threshold maps return values in [0, 1). Convention across the engine:
 * a pixel with tone v (0 = dark, 1 = light) rounds *down* when v-fraction <= t,
 * so high thresholds turn dark first.
 */
export interface ThresholdMatrix {
  size: number;
  values: Float32Array;
}

const matrixCache = new Map<string, ThresholdMatrix>();

function cached(key: string, make: () => ThresholdMatrix): ThresholdMatrix {
  let m = matrixCache.get(key);
  if (!m) {
    m = make();
    matrixCache.set(key, m);
  }
  return m;
}

/** Bayer index matrix of size n (power of two), normalised to [0,1). */
export function bayer(n: number): ThresholdMatrix {
  return cached('bayer' + n, () => {
    let m = [0];
    let size = 1;
    while (size < n) {
      const next = new Array(size * 2 * size * 2);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const v = m[y * size + x] * 4;
          const s2 = size * 2;
          next[y * s2 + x] = v;
          next[y * s2 + x + size] = v + 2;
          next[(y + size) * s2 + x] = v + 3;
          next[(y + size) * s2 + x + size] = v + 1;
        }
      }
      m = next;
      size *= 2;
    }
    const total = size * size;
    return { size, values: Float32Array.from(m, (v) => (v + 0.5) / total) };
  });
}

/** Clustered-dot matrix: thresholds grow outward from the cell centre. */
export function clusterDot(n: number): ThresholdMatrix {
  return cached('cluster' + n, () => {
    const cells: { i: number; d: number }[] = [];
    const c = (n - 1) / 2;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const dx = x - c;
        const dy = y - c;
        // tiny angular term breaks ties so dots grow in a spiral
        cells.push({ i: y * n + x, d: dx * dx + dy * dy + Math.atan2(dy, dx) * 1e-3 });
      }
    }
    cells.sort((a, b) => a.d - b.d);
    const values = new Float32Array(n * n);
    cells.forEach((cell, rank) => (values[cell.i] = 1 - (rank + 0.5) / (n * n)));
    return { size: n, values };
  });
}

/** Blue-noise threshold matrix generated with the void-and-cluster method. */
export function blueNoise(size = 64, seed = 7): ThresholdMatrix {
  return cached(`blue${size}:${seed}`, () => {
    const N = size * size;
    const R = 6;
    const sigma = 1.9;
    const kw = 2 * R + 1;
    const K = new Float32Array(kw * kw);
    for (let dy = -R; dy <= R; dy++)
      for (let dx = -R; dx <= R; dx++) K[(dy + R) * kw + dx + R] = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));

    const bits = new Uint8Array(N);
    const energy = new Float32Array(N);
    const splat = (p: number, sign: number, e: Float32Array) => {
      const px = p % size;
      const py = (p / size) | 0;
      for (let dy = -R; dy <= R; dy++) {
        const row = ((py + dy + size) % size) * size;
        for (let dx = -R; dx <= R; dx++) e[row + ((px + dx + size) % size)] += sign * K[(dy + R) * kw + dx + R];
      }
    };
    const argExtreme = (b: Uint8Array, e: Float32Array, want: number, max: boolean) => {
      let best = -1;
      let bestE = max ? -Infinity : Infinity;
      for (let i = 0; i < N; i++) {
        if (b[i] !== want) continue;
        if (max ? e[i] > bestE : e[i] < bestE) {
          bestE = e[i];
          best = i;
        }
      }
      return best;
    };

    const rand = mulberry32(seed);
    const initial = Math.max(1, Math.floor(N / 10));
    let placed = 0;
    while (placed < initial) {
      const p = Math.floor(rand() * N);
      if (bits[p]) continue;
      bits[p] = 1;
      splat(p, 1, energy);
      placed++;
    }
    // Relax the initial pattern until the tightest cluster is also the largest void.
    for (let iter = 0; iter < N; iter++) {
      const tight = argExtreme(bits, energy, 1, true);
      bits[tight] = 0;
      splat(tight, -1, energy);
      const voidP = argExtreme(bits, energy, 0, false);
      bits[voidP] = 1;
      splat(voidP, 1, energy);
      if (voidP === tight) break;
    }

    const rank = new Int32Array(N);
    // Phase 1: remove points from the initial pattern, tightest first.
    {
      const b = bits.slice();
      const e = energy.slice();
      for (let r = initial - 1; r >= 0; r--) {
        const t = argExtreme(b, e, 1, true);
        b[t] = 0;
        splat(t, -1, e);
        rank[t] = r;
      }
    }
    // Phase 2: fill the largest voids.
    for (let r = initial; r < N; r++) {
      const v = argExtreme(bits, energy, 0, false);
      bits[v] = 1;
      splat(v, 1, energy);
      rank[v] = r;
    }
    return { size, values: Float32Array.from(rank, (r) => (r + 0.5) / N) };
  });
}

export type ThresholdFn = (x: number, y: number) => number;

export function matrixFn(m: ThresholdMatrix, offX: number, offY: number): ThresholdFn {
  const { size, values } = m;
  const ox = Math.round(offX);
  const oy = Math.round(offY);
  return (x, y) => {
    const mx = (((x + ox) % size) + size) % size;
    const my = (((y + oy) % size) + size) % size;
    return values[my * size + mx];
  };
}

export function whiteNoiseFn(seed: number): ThresholdFn {
  return (x, y) => hash2(x, y, seed);
}

/** Interleaved gradient noise (Jimenez 2014): cheap, low-discrepancy. */
export function ignFn(offX: number, offY: number): ThresholdFn {
  return (x, y) => {
    const v = 0.06711056 * (x + offX) + 0.00583715 * (y + offY);
    const f = 52.9829189 * (v - Math.floor(v));
    return f - Math.floor(f);
  };
}

export type PatternKind = 'dots' | 'diamond' | 'square' | 'lines' | 'crosshatch' | 'rings' | 'waves' | 'spiral';

export interface PatternOpts {
  scale: number;
  angle: number; // degrees
  width: number;
  height: number;
  offX: number;
  offY: number;
}

const fract = (v: number) => v - Math.floor(v);
/** 1 at the centre of a stripe, 0 at its edges; uniformly distributed. */
const stripe = (v: number) => 1 - 2 * Math.abs(fract(v) - 0.5);
const DOT_EDGE = 1 - Math.PI / 4;

export function patternFn(kind: PatternKind, o: PatternOpts): ThresholdFn {
  const s = Math.max(1, o.scale);
  const a = (o.angle * Math.PI) / 180;
  const cos = Math.cos(a) / s;
  const sin = Math.sin(a) / s;
  const cx = o.width / 2;
  const cy = o.height / 2;
  const uv = (x: number, y: number): [number, number] => {
    // sample at pixel centres so cells aligned to the grid stay symmetric
    const px = x + 0.5 + o.offX;
    const py = y + 0.5 + o.offY;
    return [px * cos + py * sin, -px * sin + py * cos];
  };
  switch (kind) {
    case 'dots':
      return (x, y) => {
        const [u, v] = uv(x, y);
        const fu = fract(u) - 0.5;
        const fv = fract(v) - 0.5;
        const r = Math.sqrt(fu * fu + fv * fv);
        if (r <= 0.5) return 1 - Math.PI * r * r;
        return (DOT_EDGE * (Math.SQRT1_2 - r)) / (Math.SQRT1_2 - 0.5);
      };
    case 'diamond':
      return (x, y) => {
        const [u, v] = uv(x, y);
        const d = Math.abs(fract(u) - 0.5) + Math.abs(fract(v) - 0.5);
        return d <= 0.5 ? 1 - 2 * d * d : 2 * (1 - d) * (1 - d);
      };
    case 'square':
      return (x, y) => {
        const [u, v] = uv(x, y);
        const m = Math.max(Math.abs(fract(u) - 0.5), Math.abs(fract(v) - 0.5));
        return 1 - 4 * m * m;
      };
    case 'lines':
      return (x, y) => stripe(uv(x, y)[1]);
    case 'crosshatch':
      return (x, y) => {
        const [u, v] = uv(x, y);
        const ta = stripe(v);
        return ta > 0.5 ? ta : stripe(u) * 0.5;
      };
    case 'rings':
      return (x, y) => {
        const dx = x + 0.5 + o.offX - cx;
        const dy = y + 0.5 + o.offY - cy;
        return stripe(Math.sqrt(dx * dx + dy * dy) / s);
      };
    case 'waves':
      return (x, y) => {
        const [u, v] = uv(x, y);
        return stripe(v + 0.6 * Math.sin(u * 0.9));
      };
    case 'spiral':
      return (x, y) => {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const r = Math.sqrt(dx * dx + dy * dy) / s;
        const th = (Math.atan2(dy, dx) + a) / (Math.PI * 2);
        return stripe(r + th + o.offX / s);
      };
  }
}
