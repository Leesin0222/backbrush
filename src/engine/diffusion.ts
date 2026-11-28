/** Error-diffusion kernels: taps are [dx, dy, weight], divided by `div`. */
export interface Kernel {
  name: string;
  taps: [number, number, number][];
  div: number;
}

export const KERNELS: Record<string, Kernel> = {
  'floyd-steinberg': { name: 'Floyd–Steinberg', div: 16, taps: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
  'false-floyd': { name: 'False Floyd–Steinberg', div: 8, taps: [[1, 0, 3], [0, 1, 3], [1, 1, 2]] },
  jjn: {
    name: 'Jarvis–Judice–Ninke',
    div: 48,
    taps: [
      [1, 0, 7], [2, 0, 5],
      [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3],
      [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1],
    ],
  },
  stucki: {
    name: 'Stucki',
    div: 42,
    taps: [
      [1, 0, 8], [2, 0, 4],
      [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2],
      [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1],
    ],
  },
  burkes: {
    name: 'Burkes',
    div: 32,
    taps: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2]],
  },
  sierra: {
    name: 'Sierra',
    div: 32,
    taps: [
      [1, 0, 5], [2, 0, 3],
      [-2, 1, 2], [-1, 1, 4], [0, 1, 5], [1, 1, 4], [2, 1, 2],
      [-1, 2, 2], [0, 2, 3], [1, 2, 2],
    ],
  },
  'sierra-2': {
    name: 'Sierra Two-Row',
    div: 16,
    taps: [[1, 0, 4], [2, 0, 3], [-2, 1, 1], [-1, 1, 2], [0, 1, 3], [1, 1, 2], [2, 1, 1]],
  },
  'sierra-lite': { name: 'Sierra Lite', div: 4, taps: [[1, 0, 2], [-1, 1, 1], [0, 1, 1]] },
  atkinson: {
    name: 'Atkinson',
    div: 8,
    taps: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]],
  },
  'stevenson-arce': {
    name: 'Stevenson–Arce',
    div: 200,
    taps: [
      [2, 0, 32],
      [-3, 1, 12], [-1, 1, 26], [1, 1, 30], [3, 1, 16],
      [-2, 2, 12], [0, 2, 26], [2, 2, 12],
      [-3, 3, 5], [-1, 3, 12], [1, 3, 12], [3, 3, 5],
    ],
  },
  fan: { name: 'Fan', div: 16, taps: [[1, 0, 7], [-2, 1, 1], [-1, 1, 3], [0, 1, 5]] },
  'shiau-fan': { name: 'Shiau–Fan', div: 8, taps: [[1, 0, 4], [-2, 1, 1], [-1, 1, 1], [0, 1, 2]] },
  'shiau-fan-2': { name: 'Shiau–Fan 2', div: 16, taps: [[1, 0, 8], [-3, 1, 1], [-2, 1, 1], [-1, 1, 2], [0, 1, 4]] },
  'linear-h': { name: 'Linear Streak (H)', div: 1, taps: [[1, 0, 1]] },
  'linear-v': { name: 'Linear Streak (V)', div: 1, taps: [[0, 1, 1]] },
  diagonal: { name: 'Diagonal Drift', div: 4, taps: [[1, 1, 3], [1, 0, 1]] },
};

/**
 * What error diffusion needs from a colour model. `quantize` reads the working
 * value of pixel `i` into `cur` (clamped), writes the chosen output value into
 * `out`, and returns the palette index.
 */
export interface DiffuseTarget {
  ch: number;
  buf: Float32Array;
  quantize(i: number, x: number, y: number, cur: Float32Array, out: Float32Array): number;
}

export interface DiffuseOpts {
  serpentine: boolean;
  strength: number;
}

export function diffuse(t: DiffuseTarget, w: number, h: number, kernel: Kernel, o: DiffuseOpts): Uint8Array {
  const { ch, buf } = t;
  const idx = new Uint8Array(w * h);
  const cur = new Float32Array(ch);
  const out = new Float32Array(ch);
  const err = new Float32Array(ch);
  const taps = kernel.taps.map(([dx, dy, wt]) => [dx, dy, wt / kernel.div] as const);
  for (let y = 0; y < h; y++) {
    const rev = o.serpentine && (y & 1) === 1;
    for (let xi = 0; xi < w; xi++) {
      const x = rev ? w - 1 - xi : xi;
      const i = y * w + x;
      idx[i] = t.quantize(i, x, y, cur, out);
      for (let c = 0; c < ch; c++) err[c] = (cur[c] - out[c]) * o.strength;
      for (let k = 0; k < taps.length; k++) {
        const tap = taps[k];
        const nx = rev ? x - tap[0] : x + tap[0];
        const ny = y + tap[1];
        if (nx < 0 || nx >= w || ny >= h) continue;
        const j = (ny * w + nx) * ch;
        for (let c = 0; c < ch; c++) buf[j + c] += err[c] * tap[2];
      }
    }
  }
  return idx;
}

/** Hilbert-curve index → (x, y) for a square of side n (power of two). */
function hilbertD2xy(n: number, d: number, out: Int32Array): void {
  let x = 0;
  let y = 0;
  let t = d;
  for (let s = 1; s < n; s *= 2) {
    const rx = 1 & (t >> 1);
    const ry = 1 & (t ^ rx);
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      const tmp = x;
      x = y;
      y = tmp;
    }
    x += s * rx;
    y += s * ry;
    t >>= 2;
  }
  out[0] = x;
  out[1] = y;
}

/** Riemersma dithering: error carried along a Hilbert curve with exponential decay. */
export function riemersma(t: DiffuseTarget, w: number, h: number, o: { strength: number; history: number; decay: number }): Uint8Array {
  const { ch, buf } = t;
  const idx = new Uint8Array(w * h);
  let n = 1;
  while (n < Math.max(w, h)) n *= 2;
  const Q = Math.max(2, Math.round(o.history));
  const weights = new Float32Array(Q);
  let wsum = 0;
  for (let k = 0; k < Q; k++) {
    weights[k] = Math.pow(o.decay, k / (Q - 1));
    wsum += weights[k];
  }
  for (let k = 0; k < Q; k++) weights[k] = (weights[k] / wsum) * o.strength;
  const hist = new Float32Array(Q * ch);
  let head = 0;
  const cur = new Float32Array(ch);
  const out = new Float32Array(ch);
  const p = new Int32Array(2);
  const total = n * n;
  for (let d = 0; d < total; d++) {
    hilbertD2xy(n, d, p);
    const x = p[0];
    const y = p[1];
    if (x >= w || y >= h) continue;
    const i = y * w + x;
    for (let c = 0; c < ch; c++) {
      let acc = 0;
      for (let k = 0; k < Q; k++) acc += hist[((head - 1 - k + Q * 2) % Q) * ch + c] * weights[k];
      buf[i * ch + c] += acc;
    }
    idx[i] = t.quantize(i, x, y, cur, out);
    for (let c = 0; c < ch; c++) hist[head * ch + c] = cur[c] - out[c];
    head = (head + 1) % Q;
  }
  return idx;
}
