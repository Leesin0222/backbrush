import { describe, expect, it } from 'vitest';
import { applyAdjustments, DEFAULT_ADJUST } from '../src/engine/adjust';
import { fromLinear, hexToRgb, oklabToRgb, rgbToHex, rgbToOklab, toLinear } from '../src/engine/color';
import { KERNELS } from '../src/engine/diffusion';
import { ALGORITHMS, dither, type DitherSettings } from '../src/engine/dither';
import { applyEffects, EFFECTS } from '../src/engine/effects';
import { extractPalette, parsePalette, Quantizer } from '../src/engine/palette';
import { renderFrame } from '../src/engine/pipeline';
import { defaultSettings, normalizeSettings } from '../src/engine/settings';
import { frameToSvg } from '../src/engine/svg';
import { bayer, blueNoise, clusterDot } from '../src/engine/thresholds';

function gray(w: number, h: number, v: number): Float32Array {
  return new Float32Array(w * h * 3).fill(v);
}

function gradientRGBA(w: number, h: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      d[i] = (x / (w - 1)) * 255;
      d[i + 1] = (y / (h - 1)) * 255;
      d[i + 2] = 128;
      d[i + 3] = 255;
    }
  return d;
}

const mono = new Quantizer([[0, 0, 0], [255, 255, 255]], 'rgb');

function settings(algorithm: string, extra: Partial<DitherSettings> = {}): DitherSettings {
  return { algorithm, colorMode: 'ramp', spread: 1, bias: 0, serpentine: true, linear: false, params: {}, ...extra };
}

function meanWhite(out: Uint8ClampedArray): number {
  let s = 0;
  for (let i = 0; i < out.length; i += 4) s += out[i] / 255;
  return s / (out.length / 4);
}

describe('color', () => {
  it('round-trips hex and oklab', () => {
    expect(rgbToHex(hexToRgb('#3a7bd5'))).toBe('#3a7bd5');
    const [L, a, b] = rgbToOklab(58, 123, 213);
    expect(oklabToRgb(L, a, b)).toEqual([58, 123, 213]);
  });
});

describe('threshold matrices', () => {
  it('bayer contains every rank exactly once', () => {
    for (const n of [2, 4, 8, 16]) {
      const m = bayer(n);
      const ranks = [...m.values].map((v) => Math.round(v * n * n - 0.5)).sort((a, b) => a - b);
      expect(ranks).toEqual(Array.from({ length: n * n }, (_, i) => i));
    }
    expect([...bayer(2).values].map((v) => v * 4 - 0.5)).toEqual([0, 2, 3, 1]);
  });

  it('cluster dot and blue noise are permutations', () => {
    for (const m of [clusterDot(8), blueNoise(32, 3)]) {
      const n = m.size * m.size;
      const ranks = new Set([...m.values].map((v) => Math.round(v * n - 0.5)));
      expect(ranks.size).toBe(n);
    }
  });
});

describe('kernels', () => {
  it('weights sum to the divisor (except Atkinson, which drops 1/4)', () => {
    for (const [id, k] of Object.entries(KERNELS)) {
      const sum = k.taps.reduce((s, t) => s + t[2], 0);
      if (id === 'atkinson') expect(sum / k.div).toBeCloseTo(0.75);
      else expect(sum).toBe(k.div);
      for (const [dx, dy] of k.taps) expect(dy > 0 || (dy === 0 && dx > 0)).toBe(true);
    }
  });
});

describe('dither', () => {
  const tonePreserving = ALGORITHMS.filter((a) => !['threshold', 'cmyk', 'atkinson', 'ascii'].includes(a.id) && a.category !== 'pattern');
  const patterns = ALGORITHMS.filter((a) => a.category === 'pattern');

  it.each(patterns.map((a) => a.id))('%s pattern gets monotonically lighter', (id) => {
    const w = 96;
    let prev = -1;
    for (const v of [24, 80, 128, 176, 232]) {
      const m = meanWhite(dither(gray(w, w, v), w, w, mono, settings(id)));
      expect(m).toBeGreaterThanOrEqual(prev);
      // coarse cells only have a handful of tone steps
      expect(Math.abs(m - v / 255)).toBeLessThan(0.25);
      prev = m;
    }
  });

  it.each(tonePreserving.map((a) => a.id))('%s preserves mid-gray tone in 1-bit', (id) => {
    const w = 64;
    const h = 64;
    for (const v of [64, 128, 192]) {
      const out = dither(gray(w, h, v), w, h, mono, settings(id));
      // every pixel is pure black or white
      for (let i = 0; i < out.length; i += 4) expect(out[i] === 0 || out[i] === 255).toBe(true);
      expect(Math.abs(meanWhite(out) - v / 255)).toBeLessThan(0.09);
    }
  });

  it('rgb mode only outputs palette colours', () => {
    const q = new Quantizer([[0, 0, 0], [255, 0, 0], [0, 0, 255], [255, 255, 255]], 'oklab');
    const src = applyAdjustments(gradientRGBA(40, 30), 40, 30, DEFAULT_ADJUST);
    for (const algo of ['floyd-steinberg', 'bayer8', 'dots', 'riemersma']) {
      const out = dither(src, 40, 30, q, settings(algo, { colorMode: 'rgb' }));
      const seen = new Set<string>();
      for (let i = 0; i < out.length; i += 4) seen.add(`${out[i]},${out[i + 1]},${out[i + 2]}`);
      for (const c of seen) expect(['0,0,0', '255,0,0', '0,0,255', '255,255,255']).toContain(c);
    }
  });

  it.each(['floyd-steinberg', 'bayer4', 'dots', 'blue'])('%s changes between boil seeds', (id) => {
    const src = gray(32, 32, 120);
    const motion = (seed: number) => ({ seed, jitter: 0, offX: 0, offY: 0, angle: 0, biasOffset: 0, scaleMul: 1 });
    const a = dither(src, 32, 32, mono, settings(id), motion(1));
    const b = dither(src, 32, 32, mono, settings(id), motion(2));
    expect(a).not.toEqual(b);
  });

  it('threshold with no spread is plain rounding', () => {
    const out = dither(gray(4, 4, 100), 4, 4, mono, settings('threshold'));
    expect(meanWhite(out)).toBe(0);
  });
});

describe('linear-light dithering', () => {
  const meanLinear = (out: Uint8ClampedArray) => {
    let sum = 0;
    for (let i = 0; i < out.length; i += 4) sum += toLinear(out[i]);
    return sum / (out.length / 4);
  };

  it('round-trips linear conversion', () => {
    for (const v of [0, 1, 18, 128, 200, 255]) expect(fromLinear(toLinear(v))).toBeCloseTo(v, 0);
  });

  it.each([
    ['floyd-steinberg', 'ramp'],
    ['floyd-steinberg', 'rgb'],
    ['bayer8', 'ramp'],
    ['bayer8', 'rgb'],
    ['blue', 'rgb'],
  ] as const)('%s / %s reproduces the source luminance in 1-bit', (algo, colorMode) => {
    const lin = new Quantizer([[0, 0, 0], [255, 255, 255]], 'linear');
    for (const v of [64, 128, 200]) {
      const out = dither(gray(64, 64, v), 64, 64, colorMode === 'rgb' ? lin : mono, settings(algo, { colorMode, linear: true }));
      // naive sRGB dithering of 128 lights ~50% of pixels; linear light should light ~21.6%
      expect(Math.abs(meanLinear(out) - toLinear(v))).toBeLessThan(0.03);
    }
  });

  it('matches luminance across a multi-stop ramp', () => {
    const q = new Quantizer([[0, 0, 0], [85, 85, 85], [170, 170, 170], [255, 255, 255]], 'rgb');
    for (const v of [40, 100, 150, 220]) {
      const out = dither(gray(64, 64, v), 64, 64, q, settings('floyd-steinberg', { linear: true }));
      expect(Math.abs(meanLinear(out) - toLinear(v))).toBeLessThan(0.02);
    }
  });

  it('linear and sRGB modes differ on midtones', () => {
    const a = meanWhite(dither(gray(64, 64, 128), 64, 64, mono, settings('floyd-steinberg', { linear: false })));
    const b = meanWhite(dither(gray(64, 64, 128), 64, 64, mono, settings('floyd-steinberg', { linear: true })));
    expect(a).toBeGreaterThan(0.45);
    expect(b).toBeLessThan(0.26);
  });
});

describe('palette', () => {
  it('parses hex lists and GIMP palettes', () => {
    expect(parsePalette('ff0000\n#00FF00, 0000ff')).toEqual(['#ff0000', '#00ff00', '#0000ff']);
    expect(parsePalette('GIMP Palette\nName: x\n#\n255 0 0 red\n  0 0 0\tblack')).toEqual(['#ff0000', '#000000']);
  });

  it('extracts dark-to-light palettes', () => {
    const p = extractPalette(gradientRGBA(64, 64), 5);
    expect(p.length).toBe(5);
    const L = p.map((h) => rgbToOklab(...hexToRgb(h))[0]);
    expect([...L].sort((a, b) => a - b)).toEqual(L);
  });
});

describe('pipeline & effects', () => {
  it('renders every effect without throwing and keeps size', () => {
    const s = defaultSettings();
    s.pixelSize = 1;
    s.effects = EFFECTS.map((e, i) => ({ uid: String(i), type: e.id, enabled: true, params: {} }));
    const out = renderFrame({ width: 48, height: 32, data: gradientRGBA(48, 32), settings: s, time: 0.5, frame: 6 });
    expect(out.width).toBe(48);
    expect(out.data.length).toBe(48 * 32 * 4);
  });

  it('disabled effects are skipped', () => {
    const data = new Uint8ClampedArray([10, 20, 30, 255]);
    applyEffects({ width: 1, height: 1, data }, [{ uid: 'a', type: 'invert', enabled: false, params: {} }], { time: 0, frame: 0 });
    expect([...data]).toEqual([10, 20, 30, 255]);
  });

  it('normalizes partial / hostile settings', () => {
    const s = normalizeSettings({ pixelSize: 999, palette: { colors: ['nope'] }, dither: { algorithm: 'bayer4' }, effects: [{ type: 'bloom' }] });
    expect(s.pixelSize).toBe(32);
    expect(s.palette.colors).toEqual(defaultSettings().palette.colors);
    expect(s.dither.algorithm).toBe('bayer4');
    expect(s.dither.serpentine).toBe(true);
    expect(s.effects[0].enabled).toBe(true);
  });
});

describe('svg', () => {
  it('merges runs and uses the dominant colour as background', () => {
    const w = 4;
    const data = new Uint8ClampedArray(w * 1 * 4);
    const px = [255, 255, 0, 255];
    px.forEach((v, x) => data.set([v, v, v, 255], x * 4));
    const { svg, colors } = frameToSvg({ width: w, height: 1, data }, { scale: 2, transparentBackground: false, darkestOnly: false });
    expect(colors).toBe(2);
    expect(svg).toContain('<rect width="4" height="1" fill="#ffffff"/>');
    expect(svg).toContain('<path fill="#000000" d="M2 0h1v1h-1z"/>');
    expect(svg).toContain('width="8"');
  });
});
