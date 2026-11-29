import { describe, expect, it } from 'vitest';
import { deflateSync, inflateSync } from 'node:zlib';
import { assembleApng } from '../src/engine/apng';
import type { Frame } from '../src/engine/effects';
import { paletteAse, paletteGpl } from '../src/engine/palette-files';
import { splitPlates } from '../src/engine/plates';
import { layoutSheet, sheetJson } from '../src/engine/spritesheet';
import { assembleAnimatedWebp, webpIsLossless } from '../src/engine/webp-anim';

// ---------- PNG helpers (independent of the code under test) ----------

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const ascii = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
const u32 = (...v: number[]) => {
  const b = new Uint8Array(v.length * 4);
  v.forEach((x, i) => new DataView(b.buffer).setUint32(i * 4, x));
  return b;
};
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat([ascii(type), data]);
  return concat([u32(data.length), body, u32(crc(body))]);
}
const PNG_SIG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** RGBA 8-bit PNG; `splitIdat` spreads the zlib stream over several IDATs. */
function makePng(
  w: number,
  h: number,
  rgba: [number, number, number, number],
  o: { colorType?: number; before?: Uint8Array[]; after?: Uint8Array[]; splitIdat?: number } = {},
): { file: Uint8Array; zlib: Uint8Array } {
  const ct = o.colorType ?? 6;
  const bpp = ct === 6 ? 4 : 3;
  const raw = new Uint8Array(h * (1 + w * bpp));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) raw.set(rgba.slice(0, bpp), y * (1 + w * bpp) + 1 + x * bpp);
  const zlib = new Uint8Array(deflateSync(raw));
  const ihdr = concat([u32(w, h), Uint8Array.of(8, ct, 0, 0, 0)]);
  const parts = o.splitIdat ?? 1;
  const step = Math.ceil(zlib.length / parts);
  const idats: Uint8Array[] = [];
  for (let i = 0; i < zlib.length; i += step) idats.push(chunk('IDAT', zlib.subarray(i, i + step)));
  const file = concat([PNG_SIG, chunk('IHDR', ihdr), ...(o.before ?? []), ...idats, ...(o.after ?? []), chunk('IEND', new Uint8Array(0))]);
  return { file, zlib };
}

interface Parsed {
  type: string;
  data: Uint8Array;
  crcOk: boolean;
}
function parsePng(file: Uint8Array): Parsed[] {
  expect([...file.subarray(0, 8)]).toEqual([...PNG_SIG]);
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const out: Parsed[] = [];
  let p = 8;
  while (p < file.length) {
    const len = view.getUint32(p);
    const body = file.subarray(p + 4, p + 8 + len);
    out.push({
      type: String.fromCharCode(...body.subarray(0, 4)),
      data: body.subarray(4),
      crcOk: crc(body) === view.getUint32(p + 8 + len),
    });
    p += 12 + len;
  }
  expect(p).toBe(file.length);
  return out;
}
const be32 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(o);
const be16 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getUint16(o);

describe('APNG', () => {
  const srgb = chunk('sRGB', Uint8Array.of(0));
  const gama = chunk('gAMA', u32(45455));
  const phys = chunk('pHYs', concat([u32(2835, 2835), Uint8Array.of(1)]));
  const a = makePng(3, 2, [255, 0, 0, 255], { before: [srgb, gama, phys], after: [chunk('tEXt', ascii('Comment\0a'))] });
  const b = makePng(3, 2, [0, 255, 0, 255], { before: [phys], splitIdat: 2 });
  const c = makePng(3, 2, [0, 0, 255, 128], { splitIdat: 3 });

  it('writes chunks in order with valid CRCs and sequence numbers', () => {
    const out = parsePng(assembleApng([a.file, b.file, c.file], [100, 40, 1500], 3));
    expect(out.map((ch) => ch.type)).toEqual([
      'IHDR', 'acTL', 'sRGB', 'gAMA', 'pHYs', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'fcTL', 'fdAT', 'IEND',
    ]);
    expect(out.every((ch) => ch.crcOk)).toBe(true);
    const actl = out[1].data;
    expect([be32(actl, 0), be32(actl, 4)]).toEqual([3, 3]);

    const seqd = out.filter((ch) => ch.type === 'fcTL' || ch.type === 'fdAT');
    expect(seqd.map((ch) => be32(ch.data, 0))).toEqual([0, 1, 2, 3, 4]);

    const fctl = out.filter((ch) => ch.type === 'fcTL');
    for (const f of fctl) {
      expect(f.data.length).toBe(26);
      expect([be32(f.data, 4), be32(f.data, 8), be32(f.data, 12), be32(f.data, 16)]).toEqual([3, 2, 0, 0]);
      expect([f.data[24], f.data[25]]).toEqual([0, 0]);
    }
    expect(fctl.map((f) => [be16(f.data, 20), be16(f.data, 22)])).toEqual([[100, 1000], [40, 1000], [1500, 1000]]);
  });

  it('keeps each frame’s zlib stream intact across split IDATs', () => {
    const out = parsePng(assembleApng([a.file, b.file, c.file], [100, 100, 100]));
    const idat = out.find((ch) => ch.type === 'IDAT')!.data;
    const fdats = out.filter((ch) => ch.type === 'fdAT').map((ch) => ch.data.subarray(4));
    expect([...idat]).toEqual([...a.zlib]);
    expect([...fdats[0]]).toEqual([...b.zlib]);
    expect([...fdats[1]]).toEqual([...c.zlib]);
    expect([...inflateSync(fdats[1]).subarray(1, 5)]).toEqual([0, 0, 255, 128]);
    expect(be32(out[1].data, 4)).toBe(0); // loops forever by default
  });

  it('copes with a single frame and long delays', () => {
    const out = parsePng(assembleApng([a.file], [70000]));
    expect(out.map((ch) => ch.type)).toEqual(['IHDR', 'acTL', 'sRGB', 'gAMA', 'pHYs', 'fcTL', 'IDAT', 'IEND']);
    const f = out[5].data;
    expect(be16(f, 20) / be16(f, 22)).toBe(70);
  });

  it('rejects mismatched headers and non-PNG input', () => {
    const rgb = makePng(3, 2, [1, 2, 3, 255], { colorType: 2 });
    expect(() => assembleApng([a.file, rgb.file], [100, 100])).toThrow(/frame 1 header.*colour type 2.*colour type 6/);
    const big = makePng(4, 2, [1, 2, 3, 255]);
    expect(() => assembleApng([a.file, big.file], [100, 100])).toThrow(/4x2/);
    expect(() => assembleApng([new Uint8Array(20)], [100])).toThrow(/not a PNG/);
    expect(() => assembleApng([], [])).toThrow(/no frames/);
  });
});

// ---------- WebP ----------

const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
/** 2x2 lossless with a transparent pixel; VP8L chunk is 25 bytes (odd, padded). */
const WEBP_LOSSLESS = b64('UklGRiYAAABXRUJQVlA4TBkAAAAvAUAAEBcgEEjaH3qN+Y/5D2zhAgkR/Y8AAA==');
/** 3x3 lossy, opaque (simple VP8 layout). */
const WEBP_LOSSY = b64('UklGRjgAAABXRUJQVlA4ICwAAADQAQCdASoDAAMAAsBMJaACdLoB+AADsAD+5AF/89M15g/yc/+bArmufRUAAA==');
/** 3x3 lossy with alpha (VP8X + ALPH + VP8). */
const WEBP_LOSSY_ALPHA = b64(
  'UklGRlwAAABXRUJQVlA4WAoAAAAQAAAAAgAAAgAAQUxQSAoAAAABB1DAiAhERP8DVlA4ICwAAADQAQCdASoDAAMAAsBMJaACdLoB+AADsAD+5AF/89M15g/yc/+bArmufRUAAA==',
);

interface Riff {
  type: string;
  data: Uint8Array;
}
const le32 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(o, true);
const le24 = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8) | (d[o + 2] << 16);
function riffChunks(d: Uint8Array, start: number, end: number): Riff[] {
  const out: Riff[] = [];
  let p = start;
  while (p < end) {
    const len = le32(d, p + 4);
    out.push({ type: String.fromCharCode(...d.subarray(p, p + 4)), data: d.subarray(p + 8, p + 8 + len) });
    p += 8 + len + (len & 1);
  }
  expect(p).toBe(end);
  return out;
}
function parseWebp(file: Uint8Array) {
  expect(String.fromCharCode(...file.subarray(0, 4))).toBe('RIFF');
  expect(String.fromCharCode(...file.subarray(8, 12))).toBe('WEBP');
  expect(le32(file, 4)).toBe(file.length - 8);
  expect(file.length % 2).toBe(0);
  const top = riffChunks(file, 12, file.length);
  const anmf = top.filter((c) => c.type === 'ANMF').map((c) => ({
    x: le24(c.data, 0),
    y: le24(c.data, 3),
    w: le24(c.data, 6) + 1,
    h: le24(c.data, 9) + 1,
    duration: le24(c.data, 12),
    flags: c.data[15],
    inner: riffChunks(c.data, 16, c.data.length),
  }));
  return { top, anmf };
}

describe('animated WebP', () => {
  it('wraps lossless frames, padding odd chunks', () => {
    const file = assembleAnimatedWebp([WEBP_LOSSLESS, WEBP_LOSSLESS, WEBP_LOSSLESS], [80, 120, 0], 2, 2, 5, 0xff102030);
    const { top, anmf } = parseWebp(file);
    expect(top.map((c) => c.type)).toEqual(['VP8X', 'ANIM', 'ANMF', 'ANMF', 'ANMF']);
    const vp8x = top[0].data;
    expect(vp8x.length).toBe(10);
    expect(vp8x[0]).toBe(0x12); // animation + alpha (from the VP8L alpha bit)
    expect([le24(vp8x, 4) + 1, le24(vp8x, 7) + 1]).toEqual([2, 2]);
    const anim = top[1].data;
    expect([...anim.subarray(0, 4)]).toEqual([0x30, 0x20, 0x10, 0xff]); // BGRA
    expect(anim[4] | (anim[5] << 8)).toBe(5);
    expect(anmf.map((f) => f.duration)).toEqual([80, 120, 0]);
    for (const f of anmf) {
      expect([f.x, f.y, f.w, f.h, f.flags]).toEqual([0, 0, 2, 2, 0x02]);
      expect(f.inner.map((c) => c.type)).toEqual(['VP8L']);
      expect(f.inner[0].data.length).toBe(25);
      expect([...f.inner[0].data]).toEqual([...WEBP_LOSSLESS.subarray(20, 45)]);
    }
  });

  it('carries ALPH chunks and sets the alpha flag for lossy frames', () => {
    const file = assembleAnimatedWebp([WEBP_LOSSY, WEBP_LOSSY_ALPHA], [100, 200], 3, 3);
    const { top, anmf } = parseWebp(file);
    expect(top[0].data[0]).toBe(0x12);
    expect([...top[1].data]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(anmf.map((f) => f.inner.map((c) => c.type))).toEqual([['VP8 '], ['ALPH', 'VP8 ']]);
    expect(anmf.map((f) => f.duration)).toEqual([100, 200]);
    expect(anmf.every((f) => f.w === 3 && f.h === 3)).toBe(true);
  });

  it('leaves the alpha flag off for opaque lossy frames', () => {
    const { top, anmf } = parseWebp(assembleAnimatedWebp([WEBP_LOSSY, WEBP_LOSSY], [50], 3, 3));
    expect(top[0].data[0]).toBe(0x02);
    expect(anmf.map((f) => f.duration)).toEqual([50, 50]);
  });

  it('detects lossless files and rejects bad input', () => {
    expect(webpIsLossless(WEBP_LOSSLESS)).toBe(true);
    expect(webpIsLossless(WEBP_LOSSY)).toBe(false);
    expect(webpIsLossless(WEBP_LOSSY_ALPHA)).toBe(false);
    expect(() => assembleAnimatedWebp([new Uint8Array(16)], [1], 1, 1)).toThrow(/not a RIFF/);
    expect(() => assembleAnimatedWebp([], [], 1, 1)).toThrow(/no frames/);
  });
});

// ---------- palette files ----------

describe('palette files', () => {
  const colors = ['#000000', '#FF8000', '#0a0b0c'];

  it('writes GIMP palettes', () => {
    expect(paletteGpl(colors, 'Test\nPal')).toBe(
      'GIMP Palette\nName: Test Pal\nColumns: 3\n#\n  0   0   0\t#000000\n255 128   0\t#ff8000\n 10  11  12\t#0a0b0c\n',
    );
  });

  it('writes Adobe Swatch Exchange files', () => {
    const ase = paletteAse(colors, 'Bayer');
    const v = new DataView(ase.buffer, ase.byteOffset, ase.byteLength);
    expect(String.fromCharCode(...ase.subarray(0, 4))).toBe('ASEF');
    expect([v.getUint16(4), v.getUint16(6), v.getUint32(8)]).toEqual([1, 0, 5]);
    const readName = (p: number) => {
      const units = v.getUint16(p);
      let s = '';
      for (let i = 0; i < units - 1; i++) s += String.fromCharCode(v.getUint16(p + 2 + i * 2));
      expect(v.getUint16(p + 2 + (units - 1) * 2)).toBe(0);
      return { s, next: p + 2 + units * 2 };
    };
    const blocks: { type: number; name?: string; model?: string; rgb?: number[]; kind?: number }[] = [];
    let p = 12;
    while (p < ase.length) {
      const type = v.getUint16(p);
      const len = v.getUint32(p + 2);
      const body = p + 6;
      if (type === 0x0001) {
        const n = readName(body);
        const model = String.fromCharCode(...ase.subarray(n.next, n.next + 4));
        const rgb = [0, 1, 2].map((i) => Math.round(v.getFloat32(n.next + 4 + i * 4) * 255));
        blocks.push({ type, name: n.s, model, rgb, kind: v.getUint16(n.next + 16) });
        expect(n.next + 18 - body).toBe(len);
      } else if (type === 0xc001) {
        const n = readName(body);
        blocks.push({ type, name: n.s });
        expect(n.next - body).toBe(len);
      } else {
        blocks.push({ type });
        expect(len).toBe(0);
      }
      p = body + len;
    }
    expect(p).toBe(ase.length);
    expect(blocks).toEqual([
      { type: 0xc001, name: 'Bayer' },
      { type: 1, name: '#000000', model: 'RGB ', rgb: [0, 0, 0], kind: 2 },
      { type: 1, name: '#ff8000', model: 'RGB ', rgb: [255, 128, 0], kind: 2 },
      { type: 1, name: '#0a0b0c', model: 'RGB ', rgb: [10, 11, 12], kind: 2 },
      { type: 0xc002 },
    ]);
  });
});

// ---------- plates ----------

describe('print plates', () => {
  // 4x1: near-black, near-pink, paper, transparent pink
  const px = [
    [10, 5, 0, 255],
    [250, 100, 180, 255],
    [240, 240, 230, 255],
    [255, 105, 180, 20],
  ];
  const frame: Frame = { width: 4, height: 1, data: new Uint8ClampedArray(px.flat()) };
  const colors = ['#ff69b4', '#f5f5f0', '#000000'];
  const ink = (f: Frame) => Array.from({ length: f.width * f.height }, (_, i) => (f.data[i * 4] === 0 ? 1 : 0));

  it('skips the paper colour by default and keeps palette order', () => {
    const plates = splitPlates(frame, colors);
    expect(plates.map((p) => p.color)).toEqual(['#ff69b4', '#000000']);
    expect(plates.map((p) => ink(p.frame))).toEqual([[0, 1, 0, 0], [1, 0, 0, 0]]);
    for (const p of plates) {
      expect([p.frame.width, p.frame.height]).toEqual([4, 1]);
      for (let i = 0; i < 16; i += 4) {
        expect([0, 255]).toContain(p.frame.data[i]);
        expect(p.frame.data[i]).toBe(p.frame.data[i + 2]);
        expect(p.frame.data[i + 3]).toBe(255);
      }
    }
  });

  it('can include the lightest colour', () => {
    const plates = splitPlates(frame, colors, { skipLightest: false });
    expect(plates.map((p) => p.color)).toEqual(colors);
    expect(plates.map((p) => ink(p.frame))).toEqual([[0, 1, 0, 0], [0, 0, 1, 0], [1, 0, 0, 0]]);
  });
});

// ---------- sprite sheet ----------

describe('sprite sheet', () => {
  it('picks the most square grid', () => {
    expect(layoutSheet(16, 32, 32)).toEqual({ cols: 4, rows: 4, width: 128, height: 128 });
    expect(layoutSheet(1, 10, 20)).toEqual({ cols: 1, rows: 1, width: 10, height: 20 });
    expect(layoutSheet(10, 16, 16)).toEqual({ cols: 4, rows: 3, width: 64, height: 48 });
    expect(layoutSheet(8, 100, 25)).toEqual({ cols: 2, rows: 4, width: 200, height: 100 });
    expect(layoutSheet(7, 7, 7)).toEqual({ cols: 3, rows: 3, width: 21, height: 21 });
  });

  it('respects maxSide and throws when nothing fits', () => {
    expect(layoutSheet(16, 100, 10, 160)).toEqual({ cols: 1, rows: 16, width: 100, height: 160 });
    expect(() => layoutSheet(16, 100, 10, 159)).toThrow(/do not fit/);
    expect(layoutSheet(4, 3000, 3000, 8192)).toEqual({ cols: 2, rows: 2, width: 6000, height: 6000 });
    expect(() => layoutSheet(16, 100, 100, 350)).toThrow(/do not fit/);
    expect(() => layoutSheet(0, 10, 10)).toThrow();
  });

  it('writes TexturePacker-style JSON', () => {
    const json = JSON.parse(sheetJson('bayer', 5, 16, 8, 2, 12));
    expect(json.frames).toHaveLength(5);
    expect(json.frames.map((f: { frame: unknown }) => f.frame)).toEqual([
      { x: 0, y: 0, w: 16, h: 8 },
      { x: 16, y: 0, w: 16, h: 8 },
      { x: 0, y: 8, w: 16, h: 8 },
      { x: 16, y: 8, w: 16, h: 8 },
      { x: 0, y: 16, w: 16, h: 8 },
    ]);
    expect(json.frames[0].filename).toBe('bayer-0.png');
    expect(json.frames.every((f: { duration: number }) => f.duration === 83)).toBe(true);
    expect(json.meta).toMatchObject({ image: 'bayer.png', size: { w: 32, h: 24 }, frameRate: 12 });
    expect(JSON.parse(sheetJson('x', 12, 1, 1, 4, 10)).frames[11].filename).toBe('x-11.png');
  });
});
