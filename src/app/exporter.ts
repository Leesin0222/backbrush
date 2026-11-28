import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { zipSync } from 'fflate';
import type { Frame } from '../engine/effects';
import { frameToSvg } from '../engine/svg';

export type StillFormat = 'png' | 'jpg' | 'webp' | 'svg';
export type AnimFormat = 'gif' | 'mp4';
export type ExportFormat = StillFormat | AnimFormat;

export const FORMATS: { value: ExportFormat; label: string; animated: boolean }[] = [
  { value: 'png', label: 'PNG', animated: false },
  { value: 'jpg', label: 'JPG', animated: false },
  { value: 'webp', label: 'WebP', animated: false },
  { value: 'svg', label: 'SVG (vector)', animated: false },
  { value: 'gif', label: 'GIF (animated)', animated: true },
  { value: 'mp4', label: 'MP4 (H.264)', animated: true },
];

export interface ExportOptions {
  format: ExportFormat;
  scale: number;
  quality: number;
  svgTransparent: boolean;
  svgDarkestOnly: boolean;
}

/** Nearest-neighbour integer upscale. */
export function upscale(f: Frame, s: number, evenSize = false): Frame {
  const scale = Math.max(1, Math.round(s));
  let w = f.width * scale;
  let h = f.height * scale;
  if (evenSize) {
    w -= w % 2;
    h -= h % 2;
  }
  if (scale === 1 && w === f.width && h === f.height) return f;
  const out = new Uint8ClampedArray(w * h * 4);
  const src = new Uint32Array(f.data.buffer, f.data.byteOffset, f.width * f.height);
  const dst = new Uint32Array(out.buffer);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(f.height - 1, (y / scale) | 0);
    for (let x = 0; x < w; x++) dst[y * w + x] = src[sy * f.width + Math.min(f.width - 1, (x / scale) | 0)];
  }
  return { width: w, height: h, data: out };
}

function frameCanvas(f: Frame): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = f.width;
  c.height = f.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), 0, 0);
  return c;
}

export async function encodeStill(f: Frame, o: ExportOptions): Promise<Blob> {
  if (o.format === 'svg') {
    const { svg } = frameToSvg(f, { scale: o.scale, transparentBackground: o.svgTransparent, darkestOnly: o.svgDarkestOnly });
    return new Blob([svg], { type: 'image/svg+xml' });
  }
  const c = frameCanvas(upscale(f, o.scale));
  const type = o.format === 'jpg' ? 'image/jpeg' : o.format === 'webp' ? 'image/webp' : 'image/png';
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Encoding failed'))), type, o.quality),
  );
}

export async function copyToClipboard(f: Frame, scale: number): Promise<void> {
  const blob = await encodeStill(f, { format: 'png', scale, quality: 1, svgTransparent: false, svgDarkestOnly: false });
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** Exact palette when the frame has ≤256 colours (always true without colour effects). */
function indexFrame(f: Frame): { index: Uint8Array; palette: number[][] } {
  const px = new Uint32Array(f.data.buffer, f.data.byteOffset, f.width * f.height);
  const map = new Map<number, number>();
  const palette: number[][] = [];
  const index = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i++) {
    const c = px[i] | 0xff000000;
    let k = map.get(c);
    if (k === undefined) {
      if (palette.length >= 256) {
        const pal = quantize(f.data, 256);
        return { index: applyPalette(f.data, pal), palette: pal };
      }
      k = palette.length;
      map.set(c, k);
      palette.push([c & 255, (c >> 8) & 255, (c >> 16) & 255]);
    }
    index[i] = k;
  }
  return { index, palette };
}

export interface FrameSource {
  count: number;
  fps: number;
  /** Produces the i-th fully rendered frame. */
  get(i: number): Promise<Frame>;
}

export type Progress = (done: number, total: number) => void;

export async function encodeGif(src: FrameSource, scale: number, onProgress: Progress, signal: AbortSignal): Promise<Blob> {
  const gif = GIFEncoder();
  const delay = 1000 / src.fps;
  for (let i = 0; i < src.count; i++) {
    if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
    const f = upscale(await src.get(i), scale);
    const { index, palette } = indexFrame(f);
    gif.writeFrame(index, f.width, f.height, { palette, delay, repeat: 0 });
    onProgress(i + 1, src.count);
  }
  gif.finish();
  return new Blob([gif.bytes() as BlobPart], { type: 'image/gif' });
}

export function mp4Supported(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

async function pickAvcCodec(width: number, height: number, bitrate: number, framerate: number): Promise<string> {
  for (const codec of ['avc1.640034', 'avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42001f']) {
    try {
      const res = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate, framerate });
      if (res.supported) return codec;
    } catch {
      /* try next */
    }
  }
  throw new Error(`H.264 encoding at ${width}×${height} isn't supported by this browser. Try a smaller scale.`);
}

export async function encodeMp4(src: FrameSource, scale: number, onProgress: Progress, signal: AbortSignal): Promise<Blob> {
  if (!mp4Supported()) throw new Error('MP4 export needs WebCodecs (Chrome, Edge, Safari 17+, Firefox 130+).');
  const first = upscale(await src.get(0), scale, true);
  const { width, height } = first;
  // dithered content is all high-frequency detail; give the encoder plenty of bits
  const bitrate = Math.min(60_000_000, Math.max(2_000_000, width * height * src.fps * 0.5));
  const codec = await pickAvcCodec(width, height, bitrate, src.fps);
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width, height, frameRate: src.fps }, fastStart: 'in-memory' });
  let failure: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => (failure = e instanceof Error ? e : new Error(String(e))),
  });
  encoder.configure({ codec, width, height, bitrate, framerate: src.fps, latencyMode: 'quality' });
  const frameDur = 1_000_000 / src.fps;
  try {
    for (let i = 0; i < src.count; i++) {
      if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
      if (failure) throw failure;
      const f = i === 0 ? first : upscale(await src.get(i), scale, true);
      const vf = new VideoFrame(frameCanvas(f), { timestamp: Math.round(i * frameDur), duration: Math.round(frameDur) });
      encoder.encode(vf, { keyFrame: i % Math.max(1, Math.round(src.fps * 2)) === 0 });
      vf.close();
      // keep the encoder queue short so memory stays bounded
      while (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 5));
      onProgress(i + 1, src.count);
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

export function zipFiles(files: { name: string; data: Uint8Array }[]): Blob {
  const entries: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const f of files) {
    let name = f.name;
    let n = 2;
    while (used.has(name)) name = f.name.replace(/(\.[^.]+)?$/, `-${n++}$1`);
    used.add(name);
    entries[name] = f.data;
  }
  return new Blob([zipSync(entries, { level: 0 }) as BlobPart], { type: 'application/zip' });
}
