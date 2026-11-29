/**
 * Animated WebP assembly from still WebP files (e.g. canvas.toBlob('image/webp')).
 * The VP8/VP8L bitstreams (and ALPH for lossy alpha) are wrapped in ANMF chunks
 * without re-encoding.
 */

interface RiffChunk {
  type: string;
  data: Uint8Array;
}

function fourcc(b: Uint8Array, p: number): string {
  return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
}

/** Lists the chunks inside a RIFF/WEBP file, skipping odd-size padding. */
function readWebpChunks(file: Uint8Array): RiffChunk[] {
  if (file.length < 12 || fourcc(file, 0) !== 'RIFF' || fourcc(file, 8) !== 'WEBP')
    throw new Error('WebP: input is not a RIFF/WEBP file');
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const end = Math.min(file.length, 8 + view.getUint32(4, true));
  const out: RiffChunk[] = [];
  let p = 12;
  while (p + 8 <= end) {
    const type = fourcc(file, p);
    const len = view.getUint32(p + 4, true);
    if (p + 8 + len > end) throw new Error(`WebP: truncated ${type.trim()} chunk`);
    out.push({ type, data: file.subarray(p + 8, p + 8 + len) });
    p += 8 + len + (len & 1);
  }
  return out;
}

/** The ALPH (optional) and VP8/VP8L chunks that make up one still image. */
function imageChunks(file: Uint8Array, index: number): { chunks: RiffChunk[]; alpha: boolean } {
  const all = readWebpChunks(file);
  if (all.some((c) => c.type === 'ANIM' || c.type === 'ANMF'))
    throw new Error(`WebP: frame ${index} is already animated`);
  const image = all.find((c) => c.type === 'VP8 ' || c.type === 'VP8L');
  if (!image) throw new Error(`WebP: frame ${index} has no VP8/VP8L image data`);
  if (image.type === 'VP8L') {
    // VP8L header: 0x2f, then 14 bits w-1, 14 bits h-1, 1 bit alpha_is_used
    const alpha = image.data.length >= 5 && (image.data[4] & 0x10) !== 0;
    return { chunks: [image], alpha };
  }
  const alph = all.find((c) => c.type === 'ALPH');
  return { chunks: alph ? [alph, image] : [image], alpha: !!alph };
}

/** True when the file's image data is lossless (VP8L). */
export function webpIsLossless(file: Uint8Array): boolean {
  return readWebpChunks(file).some((c) => c.type === 'VP8L');
}

const chunkSize = (c: RiffChunk) => 8 + c.data.length + (c.data.length & 1);

function put24(b: Uint8Array, p: number, v: number): void {
  b[p] = v & 255;
  b[p + 1] = (v >>> 8) & 255;
  b[p + 2] = (v >>> 16) & 255;
}

function writeChunks(out: Uint8Array, p: number, chunks: RiffChunk[]): number {
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (const c of chunks) {
    for (let i = 0; i < 4; i++) out[p + i] = c.type.charCodeAt(i);
    view.setUint32(p + 4, c.data.length, true);
    out.set(c.data, p + 8);
    p += chunkSize(c); // padding byte is already 0
  }
  return p;
}

/**
 * Builds an animated WebP. Every frame covers the full canvas at (0,0), with
 * no blending and no disposal. `background` is 0xAARRGGBB (stored as BGRA, as
 * the ANIM chunk expects); `loops` 0 means forever. Durations are clamped to
 * the 24-bit field (about 4.6 hours).
 */
export function assembleAnimatedWebp(
  frames: Uint8Array[],
  delaysMs: number[],
  width: number,
  height: number,
  loops = 0,
  background = 0x00000000,
): Uint8Array {
  if (frames.length === 0) throw new Error('WebP: no frames');
  const maxSide = 1 << 24;
  if (!(width >= 1 && height >= 1 && width <= maxSide && height <= maxSide))
    throw new Error(`WebP: invalid canvas size ${width}x${height}`);
  const w = Math.round(width);
  const h = Math.round(height);
  const images = frames.map(imageChunks);
  const alpha = images.some((f) => f.alpha);

  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x02 | (alpha ? 0x10 : 0); // animation, alpha
  put24(vp8x, 4, w - 1);
  put24(vp8x, 7, h - 1);

  const anim = new Uint8Array(6);
  new DataView(anim.buffer).setUint32(0, background >>> 0, true);
  new DataView(anim.buffer).setUint16(4, Math.min(0xffff, Math.max(0, Math.round(loops))), true);

  const anmf = images.map((img, i): RiffChunk => {
    const inner = img.chunks.reduce((s, c) => s + chunkSize(c), 0);
    const data = new Uint8Array(16 + inner);
    const ms = delaysMs[i] ?? delaysMs[delaysMs.length - 1] ?? 100;
    // bytes 0-5: x/2, y/2 offsets stay 0
    put24(data, 6, w - 1);
    put24(data, 9, h - 1);
    put24(data, 12, Math.min(0xffffff, Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0))));
    data[15] = 0x02; // blending: do not blend; disposal: none
    writeChunks(data, 16, img.chunks);
    return { type: 'ANMF', data };
  });

  const chunks: RiffChunk[] = [
    { type: 'VP8X', data: vp8x },
    { type: 'ANIM', data: anim },
    ...anmf,
  ];
  const size = 4 + chunks.reduce((s, c) => s + chunkSize(c), 0);
  const out = new Uint8Array(8 + size);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  new DataView(out.buffer).setUint32(4, size, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  writeChunks(out, 12, chunks);
  return out;
}
