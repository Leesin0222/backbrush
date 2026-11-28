import { describe, expect, it } from 'vitest';
import { setGlyphRasterizer } from '../src/engine/ascii';
import { dither, type DitherSettings } from '../src/engine/dither';
import type { Frame } from '../src/engine/effects';
import { gradientPalette, lospecSlug, Quantizer } from '../src/engine/palette';
import { renderFrame } from '../src/engine/pipeline';
import { defaultSettings } from '../src/engine/settings';
import { decodeLook, encodeLook, lookFromHash } from '../src/app/share';
import { muxReordered, orderedFrames } from '../src/app/exporter';

const mono = new Quantizer([[0, 0, 0], [255, 255, 255]], 'rgb');
const solid = (w: number, h: number, v: number) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set([v, v, v, 255], i * 4);
  return d;
};
const asciiSettings = (params: Record<string, unknown>): DitherSettings => ({
  algorithm: 'ascii', colorMode: 'ramp', spread: 1, bias: 0, serpentine: true, linear: false, params: { ascii: params as never },
});

describe('share links', () => {
  it('round-trips a look, including keyframes, through a compact URL-safe code', () => {
    const s = defaultSettings();
    s.dither.algorithm = 'dots';
    s.palette.colors = ['#112233', '#ffeedd', '#ff0044'];
    s.keyframes = { 'adjust.contrast': [{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: 0.5, ease: 'smooth' }] };
    const code = encodeLook(s);
    expect(code).toMatch(/^1[A-Za-z0-9_-]+$/);
    expect(code.length).toBeLessThan(900);
    expect(decodeLook(code)).toEqual(s);
    expect(lookFromHash('#look=' + code)?.dither.algorithm).toBe('dots');
    expect(lookFromHash('#other')).toBeNull();
    expect(() => decodeLook('9abc')).toThrow();
  });
});

describe('palette tools', () => {
  it('builds perceptually even gradients through every stop', () => {
    const g = gradientPalette(['#000000', '#ffffff'], 5);
    expect(g).toHaveLength(5);
    expect(g[0]).toBe('#000000');
    expect(g[4]).toBe('#ffffff');
    const three = gradientPalette(['#ff0000', '#00ff00', '#0000ff'], 3);
    expect(three).toEqual(['#ff0000', '#00ff00', '#0000ff']);
  });

  it('parses Lospec slugs and URLs', () => {
    expect(lospecSlug('sweetie-16')).toBe('sweetie-16');
    expect(lospecSlug('https://lospec.com/palette-list/pico-8')).toBe('pico-8');
    expect(lospecSlug('  Endesga-32 ')).toBe('endesga-32');
    expect(lospecSlug('not a slug!')).toBeNull();
  });
});

describe('ascii custom text', () => {
  // fake font: glyph ink coverage grows with the character code
  setGlyphRasterizer((ch, size) => {
    const out = new Uint8Array(size * size);
    const fill = ch === ' ' ? 0 : Math.min(size * size, (ch.charCodeAt(0) % 7) * 6 + 4);
    for (let i = 0; i < fill; i++) out[i] = 1;
    return out;
  });
  const gray = (v: number) => new Float32Array(32 * 32 * 3).fill(v);

  it('custom characters get darker/lighter with tone', () => {
    let prev = -1;
    for (const v of [10, 120, 250]) {
      const out = dither(gray(v), 32, 32, mono, asciiSettings({ charset: 'custom', chars: ' .oO@', diffuse: false }));
      let lit = 0;
      for (let i = 0; i < out.length; i += 4) lit += out[i] ? 1 : 0;
      expect(lit).toBeGreaterThanOrEqual(prev);
      prev = lit;
    }
    expect(prev).toBeGreaterThan(0);
  });

  it('text portrait writes the text and blanks dark cells', () => {
    const dark = dither(gray(0), 32, 32, mono, asciiSettings({ charset: 'text', text: 'HI', diffuse: false }));
    expect(dark.every((v, i) => i % 4 === 3 || v === 0)).toBe(true);
    const light = dither(gray(255), 32, 32, mono, asciiSettings({ charset: 'text', text: 'HI', diffuse: false }));
    expect(light.some((v, i) => i % 4 !== 3 && v === 255)).toBe(true);
  });
});

describe('masks and draft scaling', () => {
  it('keeps the original (or clears it) outside the mask', () => {
    const s = defaultSettings();
    const data = solid(4, 1, 100);
    const mask = new Uint8Array([255, 255, 0, 0]);
    const orig = renderFrame({ width: 4, height: 1, data, settings: s, time: 0, frame: 0, mask, maskOutside: 'original' });
    expect([orig.data[8], orig.data[12]]).toEqual([100, 100]);
    expect([orig.data[0], orig.data[4]].every((v) => v !== 100)).toBe(true);
    const clear = renderFrame({ width: 4, height: 1, data, settings: s, time: 0, frame: 0, mask, maskOutside: 'transparent' });
    expect([clear.data[3], clear.data[7], clear.data[11], clear.data[15]]).toEqual([255, 255, 0, 0]);
  });

  it('draft renders shrink pixel-valued effect params with the frame', () => {
    const s = defaultSettings();
    s.effects = [{ uid: 'a', type: 'scanlines', enabled: true, params: { spacing: 8, thickness: 4, intensity: 1 } }];
    const darkRows = (f: Frame) => {
      let n = 0;
      for (let y = 0; y < f.height; y++) if (f.data[y * f.width * 4] === 0) n++;
      return n / f.height;
    };
    const full = renderFrame({ width: 8, height: 32, data: solid(8, 32, 255), settings: s, time: 0, frame: 0 });
    const draft = renderFrame({ width: 4, height: 16, data: solid(4, 16, 255), settings: s, time: 0, frame: 0, resScale: 2 });
    // same fraction of the frame is covered by scanlines at both resolutions
    expect(darkRows(draft)).toBeCloseTo(darkRows(full), 5);
  });
});

describe('ordered parallel frames', () => {
  it('yields frames in order while rendering ahead, and never exceeds the window', async () => {
    let inflight = 0;
    let peak = 0;
    const prepared: number[] = [];
    const gen = orderedFrames(
      10,
      3,
      async (i) => {
        prepared.push(i);
        return i;
      },
      async (i) => {
        inflight++;
        peak = Math.max(peak, inflight);
        await new Promise((r) => setTimeout(r, (10 - i) * 2)); // later frames finish first
        inflight--;
        return { width: 1, height: 1, data: new Uint8ClampedArray([i, 0, 0, 255]) };
      },
      new AbortController().signal,
    );
    const order: number[] = [];
    for await (const f of gen) order.push(f.data[0]);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(prepared).toEqual(order);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });
});

describe('mp4 muxing with B-frames', () => {
  const run = (ptsInDecodeOrder: number[]) => {
    const calls: { pts: number; cto: number }[] = [];
    const chunks = ptsInDecodeOrder.map((timestamp) => ({ chunk: { timestamp } as EncodedVideoChunk }));
    muxReordered({ addVideoChunk: (_c, _m, pts, cto) => calls.push({ pts: pts!, cto: cto! }) }, chunks);
    return calls;
  };

  it('keeps in-order streams untouched', () => {
    expect(run([0, 40, 80, 120])).toEqual([
      { pts: 0, cto: 0 },
      { pts: 40, cto: 0 },
      { pts: 80, cto: 0 },
      { pts: 120, cto: 0 },
    ]);
  });

  it('gives reordered streams monotonic decode times and non-negative offsets', () => {
    const calls = run([0, 120, 40, 80, 240, 160, 200]); // I P B B P B B
    const dts = calls.map((c) => c.pts - c.cto);
    expect(dts).toEqual([...dts].sort((a, b) => a - b));
    expect(new Set(dts).size).toBe(dts.length);
    expect(calls.every((c) => c.cto >= 0)).toBe(true);
    // presentation order is preserved
    const order = calls.map((c, i) => [c.pts, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    expect(order).toEqual([0, 2, 3, 1, 5, 6, 4]);
  });
});
