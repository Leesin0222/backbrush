import { describe, expect, it } from 'vitest';
import { dither, type DitherSettings } from '../src/engine/dither';
import { upscale, flatten } from '../src/engine/frame';
import { GifWriter } from '../src/engine/gif';
import { applyKeyframes, evaluate, getPath, pathLabel, pruneTracks, upsertKey, type Keyframe } from '../src/engine/keyframes';
import { Quantizer } from '../src/engine/palette';
import { renderFrame } from '../src/engine/pipeline';
import { defaultSettings, isAnimated, normalizeSettings } from '../src/engine/settings';
import { frameToSvg } from '../src/engine/svg';

const mono = new Quantizer([[0, 0, 0], [255, 255, 255]], 'rgb');
const gray = (w: number, h: number, v: number) => new Float32Array(w * h * 3).fill(v);
const ditherSettings = (algorithm: string, params = {}): DitherSettings => ({
  algorithm, colorMode: 'ramp', spread: 1, bias: 0, serpentine: true, linear: false, params: { [algorithm]: params },
});
const meanWhite = (d: Uint8ClampedArray) => {
  let s = 0;
  for (let i = 0; i < d.length; i += 4) s += d[i] / 255;
  return s / (d.length / 4);
};
function solid(w: number, h: number, rgba: [number, number, number, number]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set(rgba, i * 4);
  return d;
}

describe('keyframes', () => {
  const keys: Keyframe[] = [
    { t: 0, v: 0, ease: 'linear' },
    { t: 1, v: 10, ease: 'step' },
    { t: 2, v: 20, ease: 'smooth' },
    { t: 3, v: 0, ease: 'linear' },
  ];
  it('interpolates with per-segment easing and clamps at the ends', () => {
    expect(evaluate(keys, -1)).toBe(0);
    expect(evaluate(keys, 0.5)).toBe(5);
    expect(evaluate(keys, 1.5)).toBe(10); // hold
    expect(evaluate(keys, 2.5)).toBe(10); // smoothstep midpoint
    expect(evaluate(keys, 2.25)).toBeCloseTo(20 - 20 * (0.25 * 0.25 * (3 - 0.5)));
    expect(evaluate(keys, 9)).toBe(0);
  });

  it('upserts keys in time order and replaces near-duplicates', () => {
    let k = upsertKey(undefined, 1, 5, 0.01);
    k = upsertKey(k, 0, 1, 0.01);
    k = upsertKey(k, 1.004, 7, 0.01);
    expect(k.map((x) => [x.t, x.v])).toEqual([[0, 1], [1.004, 7]]);
  });

  it('applies tracks to adjust, dither params and effects without mutating the input', () => {
    const s = defaultSettings();
    s.effects = [{ uid: 'g1', type: 'grain', enabled: true, params: {} }];
    s.keyframes = {
      'adjust.contrast': [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 1, ease: 'linear' }],
      'dither.params.dots.scale': [{ t: 0, v: 4, ease: 'linear' }, { t: 2, v: 12, ease: 'linear' }],
      'effects.g1.amount': [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 0.5, ease: 'linear' }],
    };
    const at1 = applyKeyframes(s, 1);
    expect(at1.adjust.contrast).toBe(0.5);
    expect(at1.dither.params.dots.scale).toBe(8);
    expect(at1.effects[0].params.amount).toBe(0.25);
    expect(s.adjust.contrast).toBe(0);
    expect(getPath(s, 'dither.params.dots.angle')).toBe(45); // falls back to the default
    expect(pathLabel(s, 'effects.g1.amount')).toBe('Film Grain › Amount');
    expect(isAnimated(s)).toBe(true);
  });

  it('prunes tracks for removed effects and survives normalisation', () => {
    const s = defaultSettings();
    s.keyframes = { 'effects.gone.amount': [{ t: 0, v: 1, ease: 'linear' }], 'adjust.gamma': [{ t: 1, v: 2, ease: 'step' }] };
    expect(Object.keys(pruneTracks(s))).toEqual(['adjust.gamma']);
    const n = normalizeSettings({ keyframes: { 'adjust.gamma': [{ t: 2, v: 1 }, { t: 1, v: 'x' }, { t: 0, v: 3, ease: 'bogus' }], 'evil.path': [{ t: 0, v: 1 }] } });
    expect(n.keyframes).toEqual({ 'adjust.gamma': [{ t: 0, v: 3, ease: 'smooth' }, { t: 2, v: 1, ease: 'smooth' }] });
  });
});

describe('svg rectangle merging', () => {
  it('merges a flat block into a single rect and keeps detail exact', () => {
    // 6×4: left 4 columns white, right 2 columns black, with one black dot at (1,1)
    const w = 6, h = 4;
    const d = solid(w, h, [255, 255, 255, 255]);
    for (let y = 0; y < h; y++) for (let x = 4; x < 6; x++) d.set([0, 0, 0, 255], (y * w + x) * 4);
    d.set([0, 0, 0, 255], (1 * w + 1) * 4);
    const { svg, rects } = frameToSvg({ width: w, height: h, data: d }, { scale: 1, transparentBackground: false, darkestOnly: false });
    // black: the dot at (1,1) first, then the whole right strip as one rect (relative move)
    expect(svg).toContain('<path fill="#000000" d="M1 1h1v1h-1zm3 -1h2v4h-2z"/>');
    expect(rects).toBeLessThan(10);
  });

  it('skips transparent pixels and drops the background rect', () => {
    const d = solid(2, 1, [0, 0, 0, 255]);
    d[7] = 0; // second pixel transparent
    const { svg } = frameToSvg({ width: 2, height: 1, data: d }, { scale: 1, transparentBackground: false, darkestOnly: false });
    expect(svg).not.toContain('<rect');
    expect(svg).toContain('<path fill="#000000" d="M0 0h1v1h-1z"/>');
  });

  it('shrinks a real dither substantially versus one rect per run', () => {
    const w = 120, h = 80;
    const src = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src.fill(y < 40 ? 0 : (x / w) * 255, (y * w + x) * 3, (y * w + x) * 3 + 3);
    const out = dither(src, w, h, mono, ditherSettings('bayer4'));
    const { rects } = frameToSvg({ width: w, height: h, data: out }, { scale: 1, transparentBackground: false, darkestOnly: false });
    expect(rects).toBeLessThan(w * h * 0.35);
  });
});

describe('gif writer', () => {
  const frame = (v: number, dot: number) => {
    const d = solid(64, 64, [v, v, v, 255]);
    d.set([255, 0, 0, 255], dot * 4);
    return { width: 64, height: 64, data: d };
  };

  it('diffing makes near-static animations much smaller', () => {
    const a = new GifWriter(true);
    const b = new GifWriter(false);
    for (let i = 0; i < 10; i++) {
      // busy random-ish background that stays the same, one moving dot
      const f = frame(0, i * 65);
      for (let p = 0; p < 64 * 64; p += 7) f.data.set([(p * 37) & 255, (p * 91) & 255, (p * 13) & 255, 255], p * 4);
      a.add(f, 80);
      b.add(f, 80);
    }
    const da = a.finish();
    const db = b.finish();
    expect(String.fromCharCode(...da.slice(0, 6))).toBe('GIF89a');
    expect(da.length).toBeLessThan(db.length * 0.4);
    expect(a.frames).toBe(10);
  });

  it('handles >255 colours by quantizing', () => {
    const d = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 1024; i++) d.set([i & 255, (i >> 2) & 255, (i * 7) & 255, 255], i * 4);
    const g = new GifWriter();
    g.add({ width: 32, height: 32, data: d }, 100);
    expect(g.finish().length).toBeGreaterThan(100);
  });
});

describe('pipeline options', () => {
  it('keeps 1-bit transparency when enabled', () => {
    const s = defaultSettings();
    s.pixelSize = 1;
    const data = solid(4, 1, [128, 128, 128, 255]);
    data[3] = 0;
    data[7] = 100;
    const off = renderFrame({ width: 4, height: 1, data, settings: s, time: 0, frame: 0 });
    expect([...off.data.filter((_, i) => i % 4 === 3)]).toEqual([255, 255, 255, 255]);
    s.transparency = true;
    const on = renderFrame({ width: 4, height: 1, data, settings: s, time: 0, frame: 0 });
    expect([...on.data.filter((_, i) => i % 4 === 3)]).toEqual([0, 0, 255, 255]);
  });

  it('runs effects at source resolution when effectsHiRes is on', () => {
    const s = defaultSettings();
    s.effects = [{ uid: 's', type: 'scanlines', enabled: true, params: { spacing: 2, thickness: 1, intensity: 1 } }];
    const input = { width: 10, height: 10, data: solid(10, 10, [255, 255, 255, 255]), settings: s, time: 0, frame: 0, effectScale: 3 };
    expect(renderFrame(input).width).toBe(10);
    s.effectsHiRes = true;
    const hi = renderFrame(input);
    expect(hi.width).toBe(30);
    // rows alternate at full resolution: row 0 dark, row 1 light
    expect(hi.data[0]).toBe(0);
    expect(hi.data[30 * 4]).toBeGreaterThan(200);
  });

  it('upscale and flatten behave', () => {
    const f = { width: 1, height: 1, data: new Uint8ClampedArray([10, 20, 30, 0]) };
    expect(upscale(f, 3).data.length).toBe(36);
    expect([...flatten(f, [255, 255, 255]).data]).toEqual([255, 255, 255, 255]);
  });
});

describe('ascii', () => {
  it('blocks charset reaches both extremes and gets lighter with tone', () => {
    let prev = -1;
    for (const v of [0, 64, 128, 192, 255]) {
      const m = meanWhite(dither(gray(64, 64, v), 64, 64, mono, ditherSettings('ascii', { charset: 'blocks' })));
      expect(m).toBeGreaterThanOrEqual(prev);
      prev = m;
      if (v === 0) expect(m).toBe(0);
      if (v === 255) expect(m).toBe(1);
    }
  });

  it('every charset renders only palette colours', () => {
    for (const charset of ['ascii', 'binary', 'matrix']) {
      const out = dither(gray(40, 24, 140), 40, 24, mono, ditherSettings('ascii', { charset, scale: 2 }));
      for (let i = 0; i < out.length; i += 4) expect(out[i] === 0 || out[i] === 255).toBe(true);
      expect(meanWhite(out)).toBeGreaterThan(0.05);
    }
  });
});
