import { boxBlur } from './blur';
import { hexToRgb, luma } from './color';
import { bool, color, num, range, select, str, toggle, type ParamDef, type Params } from './params';
import { hash2 } from './random';

export interface Frame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface EffectContext {
  /** Seconds into the animation / video. */
  time: number;
  frame: number;
  /**
   * Frame pixels per parameter pixel. Draft previews render at 1/f resolution and
   * pass 1/f here so blur radii, shifts and spacings keep their on-screen size.
   */
  unit?: number;
}

/** A pixel-valued parameter converted to frame pixels. Shared with the GPU path. */
export function px(p: Params, key: string, ctx: EffectContext, fallback = 0): number {
  return num(p, key, fallback) * (ctx.unit ?? 1);
}

export interface EffectDef {
  id: string;
  name: string;
  group: 'light' | 'glitch' | 'display' | 'shape';
  params: ParamDef[];
  apply(f: Frame, p: Params, ctx: EffectContext): void;
}

export interface EffectInstance {
  uid: string;
  type: string;
  enabled: boolean;
  params: Params;
}

const seedParams = (rate: number): ParamDef[] => [
  range('rate', 'Change rate', 0, 30, 0.5, rate, '/s'),
  range('seed', 'Seed', 0, 999, 1, 1),
];

/** Seed for glitch effects: fixed, or stepping `rate` times per second. Shared with the GPU path. */
export function timeSeed(p: Params, ctx: EffectContext): number {
  return num(p, 'seed', 1) * 7919 + Math.floor(ctx.time * num(p, 'rate', 0));
}

export const EFFECTS: EffectDef[] = [
  {
    id: 'bloom',
    name: 'Bloom Glow',
    group: 'light',
    params: [
      range('threshold', 'Threshold', 0, 1, 0.01, 0.55),
      range('radius', 'Radius', 1, 48, 1, 8, 'px'),
      range('intensity', 'Intensity', 0, 4, 0.05, 1.2),
      color('tint', 'Tint', '#ffffff'),
    ],
    apply({ width: w, height: h, data }, p, ctx) {
      const th = num(p, 'threshold') * 255;
      const [tr, tg, tb] = hexToRgb(str(p, 'tint', '#ffffff')).map((v) => v / 255);
      const k = num(p, 'intensity');
      const glow = new Float32Array(w * h * 3);
      for (let i = 0; i < w * h; i++) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        const l = luma(r, g, b);
        if (l <= th) continue;
        const m = (l - th) / Math.max(1, 255 - th);
        glow[i * 3] = r * m;
        glow[i * 3 + 1] = g * m;
        glow[i * 3 + 2] = b * m;
      }
      boxBlur(glow, w, h, 3, px(p, 'radius', ctx, 8), 3);
      for (let i = 0; i < w * h; i++) {
        data[i * 4] += glow[i * 3] * k * tr;
        data[i * 4 + 1] += glow[i * 3 + 1] * k * tg;
        data[i * 4 + 2] += glow[i * 3 + 2] * k * tb;
      }
    },
  },
  {
    id: 'chromatic',
    name: 'Chromatic Aberration',
    group: 'light',
    params: [
      range('amount', 'Amount', 0, 32, 0.5, 3, 'px'),
      select('mode', 'Mode', [['radial', 'Radial'], ['linear', 'Linear']], 'radial'),
      range('angle', 'Angle', -180, 180, 1, 0, '°'),
    ],
    apply({ width: w, height: h, data }, p, ctx) {
      const src = data.slice();
      const amt = px(p, 'amount', ctx);
      const radial = str(p, 'mode') === 'radial';
      const a = (num(p, 'angle') * Math.PI) / 180;
      const cx = w / 2;
      const cy = h / 2;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let dx: number;
          let dy: number;
          if (radial) {
            dx = ((x - cx) / cx) * amt;
            dy = ((y - cy) / cy) * amt;
          } else {
            dx = Math.cos(a) * amt;
            dy = Math.sin(a) * amt;
          }
          const i = (y * w + x) * 4;
          data[i] = src[sampleIdx(x + dx, y + dy, w, h)];
          data[i + 2] = src[sampleIdx(x - dx, y - dy, w, h) + 2];
        }
      }
    },
  },
  {
    id: 'scanlines',
    name: 'Scanlines',
    group: 'display',
    params: [
      range('spacing', 'Spacing', 2, 16, 1, 3, 'px'),
      range('thickness', 'Thickness', 1, 8, 1, 1, 'px'),
      range('intensity', 'Darkness', 0, 1, 0.01, 0.45),
      range('speed', 'Roll speed', -120, 120, 1, 0, 'px/s'),
      toggle('vertical', 'Vertical', false),
    ],
    apply({ width: w, height: h, data }, p, ctx) {
      const sp = Math.max(2, Math.round(px(p, 'spacing', ctx, 3)));
      const th = Math.max(1, Math.min(sp - 1, Math.round(px(p, 'thickness', ctx, 1))));
      const mul = 1 - num(p, 'intensity');
      const shift = Math.floor(ctx.time * px(p, 'speed', ctx));
      const vertical = bool(p, 'vertical');
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const c = vertical ? x : y;
          if ((((c + shift) % sp) + sp) % sp >= th) continue;
          const i = (y * w + x) * 4;
          data[i] *= mul;
          data[i + 1] *= mul;
          data[i + 2] *= mul;
        }
      }
    },
  },
  {
    id: 'crt',
    name: 'CRT Tube',
    group: 'display',
    params: [
      range('curvature', 'Curvature', 0, 0.6, 0.01, 0.18),
      range('vignette', 'Vignette', 0, 1.5, 0.01, 0.5),
      range('mask', 'Aperture mask', 0, 1, 0.01, 0.25),
    ],
    apply({ width: w, height: h, data }, p) {
      const src = data.slice();
      const k = num(p, 'curvature');
      const vig = num(p, 'vignette');
      const mask = num(p, 'mask');
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const u = ((x + 0.5) / w) * 2 - 1;
          const v = ((y + 0.5) / h) * 2 - 1;
          const su = u * (1 + k * v * v);
          const sv = v * (1 + k * u * u);
          const i = (y * w + x) * 4;
          if (Math.abs(su) > 1 || Math.abs(sv) > 1) {
            data[i] = data[i + 1] = data[i + 2] = 0;
            continue;
          }
          const sx = (su + 1) * 0.5;
          const sy = (sv + 1) * 0.5;
          const j = sampleIdx(sx * w - 0.5, sy * h - 0.5, w, h);
          const shade = vig > 0 ? Math.pow(Math.max(0, 16 * sx * sy * (1 - sx) * (1 - sy)), vig * 0.35) : 1;
          const col = x % 3;
          data[i] = src[j] * shade * (col === 0 ? 1 : 1 - mask * 0.6);
          data[i + 1] = src[j + 1] * shade * (col === 1 ? 1 : 1 - mask * 0.6);
          data[i + 2] = src[j + 2] * shade * (col === 2 ? 1 : 1 - mask * 0.6);
        }
      }
    },
  },
  {
    id: 'grain',
    name: 'Film Grain',
    group: 'display',
    params: [range('amount', 'Amount', 0, 1, 0.01, 0.15), toggle('mono', 'Monochrome', true), toggle('animate', 'Animate', true)],
    apply({ width: w, height: h, data }, p, ctx) {
      const amt = num(p, 'amount') * 255;
      const mono = bool(p, 'mono', true);
      const seed = bool(p, 'animate', true) ? ctx.frame + 1 : 1;
      for (let i = 0; i < w * h; i++) {
        const x = i % w;
        const y = (i / w) | 0;
        if (mono) {
          const n = (hash2(x, y, seed) - 0.5) * amt;
          data[i * 4] += n;
          data[i * 4 + 1] += n;
          data[i * 4 + 2] += n;
        } else {
          data[i * 4] += (hash2(x, y, seed) - 0.5) * amt;
          data[i * 4 + 1] += (hash2(x, y, seed + 101) - 0.5) * amt;
          data[i * 4 + 2] += (hash2(x, y, seed + 202) - 0.5) * amt;
        }
      }
    },
  },
  {
    id: 'pixelsort',
    name: 'Pixel Sort',
    group: 'glitch',
    params: [
      range('low', 'Low threshold', 0, 1, 0.01, 0.25),
      range('high', 'High threshold', 0, 1, 0.01, 0.85),
      select('direction', 'Direction', [['h', 'Horizontal'], ['v', 'Vertical']], 'v'),
      toggle('reverse', 'Reverse', false),
    ],
    apply({ width: w, height: h, data }, p) {
      const lo = num(p, 'low') * 255;
      const hi = num(p, 'high') * 255;
      const vertical = str(p, 'direction') === 'v';
      const reverse = bool(p, 'reverse');
      const lines = vertical ? w : h;
      const len = vertical ? h : w;
      const keys = new Float64Array(len);
      const at = (line: number, k: number) => (vertical ? k * w + line : line * w + k) * 4;
      for (let line = 0; line < lines; line++) {
        let k = 0;
        while (k < len) {
          const l0 = lumaAt(data, at(line, k));
          if (l0 < lo || l0 > hi) {
            k++;
            continue;
          }
          let end = k;
          while (end < len) {
            const l = lumaAt(data, at(line, end));
            if (l < lo || l > hi) break;
            end++;
          }
          const n = end - k;
          if (n > 1) {
            for (let j = 0; j < n; j++) {
              const i = at(line, k + j);
              keys[j] = Math.round(luma(data[i], data[i + 1], data[i + 2])) * 16777216 + ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
            }
            const span = keys.subarray(0, n).sort();
            if (reverse) span.reverse();
            for (let j = 0; j < n; j++) {
              const i = at(line, k + j);
              const rgb = span[j] % 16777216;
              data[i] = (rgb >> 16) & 255;
              data[i + 1] = (rgb >> 8) & 255;
              data[i + 2] = rgb & 255;
            }
          }
          k = end;
        }
      }
    },
  },
  {
    id: 'slice',
    name: 'Slice Glitch',
    group: 'glitch',
    params: [
      range('amount', 'Amount', 0, 1, 0.01, 0.3),
      range('shift', 'Max shift', 0, 300, 1, 24, 'px'),
      range('height', 'Slice height', 1, 64, 1, 6, 'px'),
      toggle('split', 'Channel split', true),
      ...seedParams(6),
    ],
    apply({ width: w, height: h, data }, p, ctx) {
      const src = data.slice();
      const seed = timeSeed(p, ctx);
      const amt = num(p, 'amount');
      const maxShift = px(p, 'shift', ctx);
      const sh = Math.max(1, Math.round(px(p, 'height', ctx, 6)));
      const split = bool(p, 'split', true);
      for (let y = 0; y < h; y++) {
        const band = Math.floor(y / sh);
        if (hash2(band, 0, seed) >= amt) continue;
        const off = Math.round((hash2(band, 1, seed) * 2 - 1) * maxShift);
        const co = split ? Math.round(off * 0.3) : 0;
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const sx = (((x - off) % w) + w) % w;
          const rx = (((sx - co) % w) + w) % w;
          data[i] = src[(y * w + rx) * 4];
          data[i + 1] = src[(y * w + sx) * 4 + 1];
          data[i + 2] = src[(y * w + sx) * 4 + 2];
        }
      }
    },
  },
  {
    id: 'blocks',
    name: 'Block Corrupt',
    group: 'glitch',
    params: [
      range('size', 'Block size', 2, 64, 1, 16, 'px'),
      range('amount', 'Amount', 0, 1, 0.01, 0.12),
      ...seedParams(4),
    ],
    apply({ width: w, height: h, data }, p, ctx) {
      const src = data.slice();
      const seed = timeSeed(p, ctx);
      const bs = Math.max(2, Math.round(px(p, 'size', ctx, 16)));
      const amt = num(p, 'amount');
      const bw = Math.ceil(w / bs);
      const bh = Math.ceil(h / bs);
      for (let by = 0; by < bh; by++) {
        for (let bx = 0; bx < bw; bx++) {
          const r = hash2(bx, by, seed);
          if (r >= amt) continue;
          const action = Math.floor(hash2(bx, by, seed + 1) * 3);
          const x0 = bx * bs;
          const y0 = by * bs;
          const x1 = Math.min(w, x0 + bs);
          const y1 = Math.min(h, y0 + bs);
          if (action === 0) {
            // copy a block from elsewhere
            const sx0 = Math.floor(hash2(bx, by, seed + 2) * bw) * bs;
            const sy0 = Math.floor(hash2(bx, by, seed + 3) * bh) * bs;
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++) {
                const j = sampleIdx(sx0 + x - x0, sy0 + y - y0, w, h);
                const i = (y * w + x) * 4;
                data[i] = src[j];
                data[i + 1] = src[j + 1];
                data[i + 2] = src[j + 2];
              }
          } else if (action === 1) {
            // macroblock: flatten to the block average
            let sr = 0;
            let sg = 0;
            let sb = 0;
            const n = (x1 - x0) * (y1 - y0);
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++) {
                const i = (y * w + x) * 4;
                sr += src[i];
                sg += src[i + 1];
                sb += src[i + 2];
              }
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++) {
                const i = (y * w + x) * 4;
                data[i] = sr / n;
                data[i + 1] = sg / n;
                data[i + 2] = sb / n;
              }
          } else {
            // rotate channels
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++) {
                const i = (y * w + x) * 4;
                data[i] = src[i + 1];
                data[i + 1] = src[i + 2];
                data[i + 2] = src[i];
              }
          }
        }
      }
    },
  },
  {
    id: 'wave',
    name: 'Wave Warp',
    group: 'shape',
    params: [
      range('amplitude', 'Amplitude', 0, 80, 0.5, 6, 'px'),
      range('wavelength', 'Wavelength', 2, 600, 1, 80, 'px'),
      range('speed', 'Speed', -8, 8, 0.05, 0.5, 'Hz'),
      select('direction', 'Direction', [['h', 'Horizontal'], ['v', 'Vertical']], 'h'),
    ],
    apply({ width: w, height: h, data }, p, ctx) {
      const src = data.slice();
      const amp = px(p, 'amplitude', ctx);
      const wl = Math.max(1, px(p, 'wavelength', ctx, 80));
      const phase = ctx.time * num(p, 'speed') * Math.PI * 2;
      const horizontal = str(p, 'direction') === 'h';
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const j = horizontal
            ? sampleIdx(x + amp * Math.sin((y / wl) * Math.PI * 2 + phase), y, w, h)
            : sampleIdx(x, y + amp * Math.sin((x / wl) * Math.PI * 2 + phase), w, h);
          data[i] = src[j];
          data[i + 1] = src[j + 1];
          data[i + 2] = src[j + 2];
        }
      }
    },
  },
  {
    id: 'smear',
    name: 'Signal Smear',
    group: 'glitch',
    params: [range('decay', 'Trail length', 0, 0.99, 0.01, 0.85), range('threshold', 'Threshold', 0, 1, 0.01, 0.6)],
    apply({ width: w, height: h, data }, p, ctx) {
      // decay is per pixel; keep the trail's on-screen length at other resolutions
      const decay = Math.pow(num(p, 'decay'), 1 / (ctx.unit ?? 1));
      const th = num(p, 'threshold') * 255;
      for (let y = 0; y < h; y++) {
        let cr = 0;
        let cg = 0;
        let cb = 0;
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          cr *= decay;
          cg *= decay;
          cb *= decay;
          if (luma(data[i], data[i + 1], data[i + 2]) > th) {
            cr = Math.max(cr, data[i]);
            cg = Math.max(cg, data[i + 1]);
            cb = Math.max(cb, data[i + 2]);
          }
          data[i] = Math.max(data[i], cr);
          data[i + 1] = Math.max(data[i + 1], cg);
          data[i + 2] = Math.max(data[i + 2], cb);
        }
      }
    },
  },
  {
    id: 'shake',
    name: 'Camera Shake',
    group: 'shape',
    params: [range('amount', 'Amount', 0, 40, 0.5, 3, 'px'), ...seedParams(12)],
    apply({ width: w, height: h, data }, p, ctx) {
      const seed = timeSeed(p, ctx);
      const amt = px(p, 'amount', ctx);
      const dx = Math.round((hash2(0, 0, seed) * 2 - 1) * amt);
      const dy = Math.round((hash2(1, 0, seed) * 2 - 1) * amt);
      if (!dx && !dy) return;
      const src = data.slice();
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const j = sampleIdx(x - dx, y - dy, w, h);
          data[i] = src[j];
          data[i + 1] = src[j + 1];
          data[i + 2] = src[j + 2];
        }
    },
  },
  {
    id: 'mirror',
    name: 'Mirror',
    group: 'shape',
    params: [select('mode', 'Mode', [['h', 'Left → Right'], ['v', 'Top → Bottom'], ['quad', 'Kaleido (4-way)']], 'h')],
    apply({ width: w, height: h, data }, p) {
      const mode = str(p, 'mode', 'h');
      const mx = mode === 'h' || mode === 'quad';
      const my = mode === 'v' || mode === 'quad';
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const sx = mx && x >= w / 2 ? w - 1 - x : x;
          const sy = my && y >= h / 2 ? h - 1 - y : y;
          if (sx === x && sy === y) continue;
          const i = (y * w + x) * 4;
          const j = (sy * w + sx) * 4;
          data[i] = data[j];
          data[i + 1] = data[j + 1];
          data[i + 2] = data[j + 2];
        }
    },
  },
  {
    id: 'outline',
    name: 'Edge Outline',
    group: 'shape',
    params: [
      range('threshold', 'Threshold', 0.01, 1, 0.01, 0.25),
      color('color', 'Color', '#000000'),
      toggle('only', 'Edges only', false),
      color('background', 'Background', '#ffffff'),
    ],
    apply({ width: w, height: h, data }, p) {
      const L = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) L[i] = lumaAt(data, i * 4) / 255;
      const th = num(p, 'threshold');
      const [cr, cg, cb] = hexToRgb(str(p, 'color', '#000000'));
      const only = bool(p, 'only');
      const [br, bg, bb] = hexToRgb(str(p, 'background', '#ffffff'));
      const at = (x: number, y: number) => L[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
          const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
          const i = (y * w + x) * 4;
          if (Math.sqrt(gx * gx + gy * gy) / 4 > th) {
            data[i] = cr;
            data[i + 1] = cg;
            data[i + 2] = cb;
          } else if (only) {
            data[i] = br;
            data[i + 1] = bg;
            data[i + 2] = bb;
          }
        }
    },
  },
  {
    id: 'invert',
    name: 'Invert',
    group: 'light',
    params: [range('amount', 'Amount', 0, 1, 0.01, 1)],
    apply({ width: w, height: h, data }, p) {
      const a = num(p, 'amount', 1);
      for (let i = 0; i < w * h * 4; i += 4) {
        data[i] += (255 - 2 * data[i]) * a;
        data[i + 1] += (255 - 2 * data[i + 1]) * a;
        data[i + 2] += (255 - 2 * data[i + 2]) * a;
      }
    },
  },
];

export const EFFECT_MAP = new Map(EFFECTS.map((e) => [e.id, e]));

/** Effect params with defaults filled in. */
export function effectParams(fx: EffectInstance): Params {
  const def = EFFECT_MAP.get(fx.type);
  const params: Params = {};
  for (const d of def?.params ?? []) params[d.key] = d.default;
  return { ...params, ...fx.params };
}

export function applyEffects(f: Frame, effects: EffectInstance[], ctx: EffectContext): void {
  for (const fx of effects) {
    if (!fx.enabled) continue;
    const def = EFFECT_MAP.get(fx.type);
    if (!def) continue;
    const params: Params = {};
    for (const d of def.params) params[d.key] = d.default;
    def.apply(f, { ...params, ...fx.params }, ctx);
  }
}

function sampleIdx(x: number, y: number, w: number, h: number): number {
  const sx = Math.min(w - 1, Math.max(0, Math.round(x)));
  const sy = Math.min(h - 1, Math.max(0, Math.round(y)));
  return (sy * w + sx) * 4;
}

function lumaAt(d: Uint8ClampedArray, i: number): number {
  return luma(d[i], d[i + 1], d[i + 2]);
}
