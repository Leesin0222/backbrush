/**
 * Animated PNG assembly from still PNG files (e.g. canvas.toBlob('image/png')).
 * No re-encoding: each frame's compressed IDAT stream is reused as-is, so all
 * frames must share one IHDR (size, bit depth, colour type, interlace).
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (ISO 3309) as used by PNG, over one or more byte runs. */
export function crc32(...parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface PngChunk {
  type: string;
  data: Uint8Array;
}

/** Splits a PNG file into chunks (CRCs are not verified). */
export function readPngChunks(file: Uint8Array): PngChunk[] {
  if (file.length < 8 || SIGNATURE.some((b, i) => file[i] !== b)) throw new Error('APNG: input is not a PNG file');
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const out: PngChunk[] = [];
  let p = 8;
  while (p + 8 <= file.length) {
    const len = view.getUint32(p);
    const type = String.fromCharCode(file[p + 4], file[p + 5], file[p + 6], file[p + 7]);
    if (p + 12 + len > file.length) throw new Error(`APNG: truncated ${type} chunk`);
    out.push({ type, data: file.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === 'IEND') break;
  }
  return out;
}

const sameBytes = (a: Uint8Array | undefined, b: Uint8Array | undefined) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));

function describeIhdr(d: Uint8Array | undefined): string {
  if (!d || d.length !== 13) return 'missing IHDR';
  const v = new DataView(d.buffer, d.byteOffset, 13);
  return `${v.getUint32(0)}x${v.getUint32(4)}, bit depth ${d[8]}, colour type ${d[9]}, interlace ${d[12]}`;
}

/** Integer delay fraction: ms/1000, or centiseconds when ms overflows 16 bits. */
function delayFraction(ms: number): [number, number] {
  const v = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  if (v <= 0xffff) return [v, 1000];
  return [Math.min(0xffff, Math.round(v / 10)), 100];
}

/**
 * Builds an APNG from complete PNG files. Ancillary chunks that precede IDAT
 * (PLTE, tRNS, sRGB, gAMA, pHYs, iCCP...) come from the first frame only;
 * chunks after the image data are dropped. `loops` 0 means forever.
 */
export function assembleApng(frames: Uint8Array[], delaysMs: number[], loops = 0): Uint8Array {
  if (frames.length === 0) throw new Error('APNG: no frames');
  const parsed = frames.map(readPngChunks);
  const ihdr = parsed[0].find((c) => c.type === 'IHDR');
  if (!ihdr || ihdr.data.length !== 13) throw new Error('APNG: first frame has no IHDR');
  const ihdrView = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, 13);
  const width = ihdrView.getUint32(0);
  const height = ihdrView.getUint32(4);
  const plte = parsed[0].find((c) => c.type === 'PLTE');

  const images = parsed.map((chunks, i) => {
    const h = chunks.find((c) => c.type === 'IHDR');
    if (!sameBytes(h?.data, ihdr.data))
      throw new Error(`APNG: frame ${i} header (${describeIhdr(h?.data)}) differs from frame 0 (${describeIhdr(ihdr.data)})`);
    if (!sameBytes(chunks.find((c) => c.type === 'PLTE')?.data, plte?.data))
      throw new Error(`APNG: frame ${i} palette differs from frame 0`);
    const idat = chunks.filter((c) => c.type === 'IDAT');
    if (idat.length === 0) throw new Error(`APNG: frame ${i} has no image data`);
    return idat.map((c) => c.data);
  });

  const head: PngChunk[] = [];
  for (const c of parsed[0]) {
    if (c.type === 'IDAT') break;
    if (c.type !== 'IHDR' && c.type !== 'acTL' && c.type !== 'fcTL') head.push(c);
  }

  const out: PngChunk[] = [{ type: 'IHDR', data: ihdr.data }];
  const actl = new Uint8Array(8);
  new DataView(actl.buffer).setUint32(0, frames.length);
  new DataView(actl.buffer).setUint32(4, Math.max(0, Math.round(loops)));
  out.push({ type: 'acTL', data: actl }, ...head);

  let seq = 0;
  images.forEach((idat, i) => {
    const fctl = new Uint8Array(26);
    const v = new DataView(fctl.buffer);
    const [num, den] = delayFraction(delaysMs[i] ?? delaysMs[delaysMs.length - 1] ?? 100);
    v.setUint32(0, seq++);
    v.setUint32(4, width);
    v.setUint32(8, height);
    // x/y offsets stay 0
    v.setUint16(20, num);
    v.setUint16(22, den);
    fctl[24] = 0; // APNG_DISPOSE_OP_NONE
    fctl[25] = 0; // APNG_BLEND_OP_SOURCE
    out.push({ type: 'fcTL', data: fctl });
    if (i === 0) {
      for (const d of idat) out.push({ type: 'IDAT', data: d });
      return;
    }
    // one zlib stream may span several IDATs; join it into a single fdAT
    const size = idat.reduce((s, d) => s + d.length, 0);
    const fdat = new Uint8Array(4 + size);
    new DataView(fdat.buffer).setUint32(0, seq++);
    let o = 4;
    for (const d of idat) {
      fdat.set(d, o);
      o += d.length;
    }
    out.push({ type: 'fdAT', data: fdat });
  });
  out.push({ type: 'IEND', data: new Uint8Array(0) });
  return writePng(out);
}

function writePng(chunks: PngChunk[]): Uint8Array {
  const total = 8 + chunks.reduce((s, c) => s + 12 + c.data.length, 0);
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  buf.set(SIGNATURE, 0);
  let p = 8;
  for (const c of chunks) {
    view.setUint32(p, c.data.length);
    for (let i = 0; i < 4; i++) buf[p + 4 + i] = c.type.charCodeAt(i);
    buf.set(c.data, p + 8);
    view.setUint32(p + 8 + c.data.length, crc32(buf.subarray(p + 4, p + 8 + c.data.length)));
    p += 12 + c.data.length;
  }
  return buf;
}
