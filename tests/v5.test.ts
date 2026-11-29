import { describe, expect, it } from 'vitest';
import { pathRange } from '../src/engine/keyframes';
import { floodSelect, lumaSelect } from '../src/engine/selection';
import { renderFrame } from '../src/engine/pipeline';
import { defaultSettings } from '../src/engine/settings';

/** 6×4 image: left half red, right half blue, with a red pixel inside the blue half. */
function twoTone(): Uint8ClampedArray {
  const w = 6, h = 4;
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) d.set(x < 3 ? [220, 30, 30, 255] : [30, 40, 220, 255], (y * w + x) * 4);
  d.set([220, 30, 30, 255], (1 * w + 5) * 4); // isolated red island
  return d;
}

describe('selection', () => {
  it('magic wand selects the contiguous similar region only', () => {
    const sel = floodSelect(twoTone(), 6, 4, 0, 0, 0.1);
    const count = sel.reduce((a, v) => a + (v ? 1 : 0), 0);
    expect(count).toBe(12); // the left red half, not the island
    expect(sel[1 * 6 + 5]).toBe(0);
    expect(sel[0]).toBe(255);
  });

  it('a large tolerance spreads across colours', () => {
    const sel = floodSelect(twoTone(), 6, 4, 0, 0, 1);
    expect(sel.every((v) => v === 255)).toBe(true);
  });

  it('brightness selection keeps the range with soft edges', () => {
    const d = new Uint8ClampedArray(5 * 4);
    [0, 64, 128, 192, 255].forEach((v, i) => d.set([v, v, v, 255], i * 4));
    const sel = lumaSelect(d, 5, 1, 0.45, 0.8, 0.05);
    expect(sel[0]).toBe(0);
    expect(sel[2]).toBe(255); // 128 ≈ 0.50
    expect(sel[4]).toBe(0);
  });
});

describe('soft masks', () => {
  it('blends dither and original in proportion at feathered edges', () => {
    const s = defaultSettings();
    s.dither.algorithm = 'threshold';
    s.palette.colors = ['#000000', '#ffffff'];
    const data = new Uint8ClampedArray(3 * 4);
    for (let i = 0; i < 3; i++) data.set([200, 200, 200, 255], i * 4); // dithers to white
    const mask = new Uint8Array([255, 128, 0]);
    const out = renderFrame({ width: 3, height: 1, data, settings: s, time: 0, frame: 0, mask, maskOutside: 'original' });
    expect(out.data[0]).toBe(255); // dithered
    expect(out.data[8]).toBe(200); // original
    expect(out.data[4]).toBeGreaterThan(200); // in between
    expect(out.data[4]).toBeLessThan(255);
  });
});

describe('keyframe ranges', () => {
  it('knows the slider range of every kind of path', () => {
    const s = defaultSettings();
    s.effects = [{ uid: 'g', type: 'grain', enabled: true, params: {} }];
    expect(pathRange(s, 'adjust.gamma')).toEqual([0.2, 3]);
    expect(pathRange(s, 'dither.params.dots.scale')).toEqual([2, 64]);
    expect(pathRange(s, 'effects.g.amount')).toEqual([0, 1]);
  });
});
