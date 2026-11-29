import { ArrayBufferTarget as Mp4Target, Muxer as Mp4Muxer } from 'mp4-muxer';
import { ArrayBufferTarget as WebmTarget, Muxer as WebmMuxer } from 'webm-muxer';
import { zipSync } from 'fflate';
import type { Frame } from '../engine/effects';
import { flatten, upscale } from '../engine/frame';
import { GifWriter } from '../engine/gif';
import { assembleApng } from '../engine/apng';
import { splitPlates } from '../engine/plates';
import { layoutSheet, sheetJson } from '../engine/spritesheet';
import { frameToSvg } from '../engine/svg';
import { assembleAnimatedWebp, webpIsLossless } from '../engine/webp-anim';

export { upscale };

export type StillFormat = 'png' | 'jpg' | 'webp' | 'svg' | 'plates';
export type VideoFormat = 'mp4' | 'webm';
export type AnimFormat = 'gif' | 'apng' | 'webpanim' | 'sheet' | VideoFormat;
export type ExportFormat = StillFormat | AnimFormat;

export const FORMATS: { value: ExportFormat; label: string; animated: boolean; ext: string }[] = [
  { value: 'png', label: 'PNG', animated: false, ext: 'png' },
  { value: 'jpg', label: 'JPG', animated: false, ext: 'jpg' },
  { value: 'webp', label: 'WebP', animated: false, ext: 'webp' },
  { value: 'svg', label: 'SVG (vector)', animated: false, ext: 'svg' },
  { value: 'plates', label: 'Print plates (ZIP)', animated: false, ext: 'zip' },
  { value: 'gif', label: 'GIF (animated)', animated: true, ext: 'gif' },
  { value: 'apng', label: 'APNG (animated PNG)', animated: true, ext: 'png' },
  { value: 'webpanim', label: 'WebP (animated)', animated: true, ext: 'webp' },
  { value: 'sheet', label: 'Sprite sheet (ZIP)', animated: true, ext: 'zip' },
  { value: 'mp4', label: 'MP4 (H.264)', animated: true, ext: 'mp4' },
  { value: 'webm', label: 'WebM (VP9)', animated: true, ext: 'webm' },
];

export interface ExportOptions {
  format: ExportFormat;
  scale: number;
  quality: number;
  svgTransparent: boolean;
  svgDarkestOnly: boolean;
  /** Keep the source video's audio in MP4/WebM exports. */
  audio?: boolean;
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
  // JPEG has no alpha: put transparent areas on white instead of black
  const c = frameCanvas(upscale(o.format === 'jpg' ? flatten(f, [255, 255, 255]) : f, o.scale));
  const type = o.format === 'jpg' ? 'image/jpeg' : o.format === 'webp' ? 'image/webp' : 'image/png';
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Encoding failed'))), type, o.quality),
  );
}

function canvasBytes(c: HTMLCanvasElement, type: string, quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    c.toBlob(async (b) => (b && b.type === type ? resolve(new Uint8Array(await b.arrayBuffer())) : reject(new Error('Encoding failed'))), type, quality),
  );
}

/** One black-on-white PNG per ink, for Risograph or screen printing, in a ZIP. */
export async function encodePlates(f: Frame, colors: string[], scale: number): Promise<Blob> {
  const plates = splitPlates(f, colors);
  if (!plates.length) throw new Error('This palette has only the paper colour, so there is nothing to print.');
  const files = await Promise.all(
    plates.map(async (p, i) => ({
      name: `${String(i + 1).padStart(2, '0')}-${p.color.replace('#', '')}.png`,
      data: await canvasBytes(frameCanvas(upscale(p.frame, scale)), 'image/png'),
    })),
  );
  files.push({ name: 'preview.png', data: await canvasBytes(frameCanvas(upscale(f, scale)), 'image/png') });
  return zipFiles(files);
}

let losslessWebp: Promise<boolean> | null = null;
/** True when canvas.toBlob can write lossless WebP (Chrome can; Safari can't write WebP at all). */
export function canEncodeLosslessWebp(): Promise<boolean> {
  losslessWebp ??= (async () => {
    const c = document.createElement('canvas');
    c.width = c.height = 4;
    try {
      return webpIsLossless(await canvasBytes(c, 'image/webp', 1));
    } catch {
      return false;
    }
  })();
  return losslessWebp;
}

/** Animated PNG, WebP (lossless) or a sprite sheet with its JSON, from rendered frames. */
export async function encodeFrames(format: 'apng' | 'webpanim' | 'sheet', src: FrameStream, scale: number, name: string, onProgress: Progress, signal: AbortSignal): Promise<Blob> {
  const delay = 1000 / src.fps;
  const frames: Uint8Array[] = [];
  let sheet: { canvas: HTMLCanvasElement; cols: number; w: number; h: number } | null = null;
  let size = { w: 0, h: 0 };
  let i = 0;
  for await (const raw of src.frames) {
    if (signal.aborted) throw aborted();
    const f = upscale(raw, scale);
    size = { w: f.width, h: f.height };
    if (format === 'sheet') {
      if (!sheet) {
        const l = layoutSheet(src.count, f.width, f.height);
        const canvas = document.createElement('canvas');
        canvas.width = l.width;
        canvas.height = l.height;
        sheet = { canvas, cols: l.cols, w: f.width, h: f.height };
      }
      sheet.canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), (i % sheet.cols) * sheet.w, Math.floor(i / sheet.cols) * sheet.h);
    } else {
      const bytes = await canvasBytes(frameCanvas(f), format === 'apng' ? 'image/png' : 'image/webp', 1);
      if (format === 'webpanim' && !webpIsLossless(bytes)) throw new Error('This browser can only write lossy WebP, which would blur the dither. Try APNG or GIF.');
      frames.push(bytes);
    }
    onProgress(++i, src.count);
  }
  if (format === 'apng') return new Blob([assembleApng(frames, frames.map(() => delay)) as BlobPart], { type: 'image/png' });
  if (format === 'webpanim') return new Blob([assembleAnimatedWebp(frames, frames.map(() => delay), size.w, size.h) as BlobPart], { type: 'image/webp' });
  const s = sheet!;
  return zipFiles([
    { name: `${name}.png`, data: await canvasBytes(s.canvas, 'image/png') },
    { name: `${name}.json`, data: new TextEncoder().encode(sheetJson(name, i, s.w, s.h, s.cols, src.fps)) },
  ]);
}

export async function copyToClipboard(f: Frame, scale: number): Promise<void> {
  const blob = await encodeStill(f, { format: 'png', scale, quality: 1, svgTransparent: false, svgDarkestOnly: false });
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** A rendered animation: frames arrive in order (rendering may run ahead in parallel). */
export interface FrameStream {
  count: number;
  fps: number;
  frames: AsyncIterable<Frame>;
}

export type Progress = (done: number, total: number) => void;

const aborted = () => new DOMException('Export cancelled', 'AbortError');

export async function encodeGif(src: FrameStream, scale: number, onProgress: Progress, signal: AbortSignal): Promise<Blob> {
  const gif = new GifWriter(true);
  const delay = 1000 / src.fps;
  let i = 0;
  for await (const f of src.frames) {
    if (signal.aborted) throw aborted();
    gif.add(upscale(f, scale), delay);
    onProgress(++i, src.count);
  }
  return new Blob([gif.finish() as BlobPart], { type: 'image/gif' });
}

/** Which animated formats this browser can encode (probed once, at a small size). */
export async function probeVideoFormats(): Promise<Record<VideoFormat, boolean>> {
  const out: Record<VideoFormat, boolean> = { mp4: false, webm: false };
  if (!videoSupported()) return out;
  for (const fmt of ['mp4', 'webm'] as VideoFormat[]) {
    for (const c of VIDEO_CODECS[fmt]) {
      try {
        if ((await VideoEncoder.isConfigSupported({ codec: c.config, width: 640, height: 360, bitrate: 2_000_000, framerate: 24 })).supported) {
          out[fmt] = true;
          break;
        }
      } catch {
        /* unsupported */
      }
    }
  }
  return out;
}

export function videoSupported(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

/** Decodes the audio track of a media file, resampled to 48 kHz. Null when there is none. */
export async function decodeAudio(file: Blob): Promise<AudioBuffer | null> {
  try {
    const ctx = new OfflineAudioContext(2, 1, 48_000);
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

interface CodecPlan {
  config: string;
  mux: string;
}

const VIDEO_CODECS: Record<VideoFormat, CodecPlan[]> = {
  mp4: ['avc1.640034', 'avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42001f'].map((config) => ({ config, mux: 'avc' })),
  webm: [
    { config: 'vp09.00.40.08', mux: 'V_VP9' },
    { config: 'vp09.00.10.08', mux: 'V_VP9' },
    { config: 'vp8', mux: 'V_VP8' },
  ],
};

const AUDIO_CODECS: Record<VideoFormat, CodecPlan[]> = {
  mp4: [
    { config: 'mp4a.40.2', mux: 'aac' },
    { config: 'opus', mux: 'opus' },
  ],
  webm: [{ config: 'opus', mux: 'A_OPUS' }],
};

async function pickVideo(fmt: VideoFormat, width: number, height: number, bitrate: number, framerate: number): Promise<CodecPlan> {
  for (const c of VIDEO_CODECS[fmt]) {
    try {
      if ((await VideoEncoder.isConfigSupported({ codec: c.config, width, height, bitrate, framerate })).supported) return c;
    } catch {
      /* try next */
    }
  }
  throw new Error(`${fmt.toUpperCase()} encoding at ${width}×${height} isn't supported by this browser. Try a smaller scale.`);
}

async function pickAudio(fmt: VideoFormat, sampleRate: number, numberOfChannels: number): Promise<CodecPlan | null> {
  if (typeof AudioEncoder === 'undefined') return null;
  for (const c of AUDIO_CODECS[fmt]) {
    try {
      if ((await AudioEncoder.isConfigSupported({ codec: c.config, sampleRate, numberOfChannels, bitrate: 160_000 })).supported) return c;
    } catch {
      /* try next */
    }
  }
  return null;
}

/** The subset of mp4-muxer / webm-muxer we use. */
interface AnyMuxer {
  addVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata, timestamp?: number, compositionTimeOffset?: number): void;
  addAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): void;
  finalize(): void;
  target: { buffer: ArrayBuffer };
}

/** Encodes `seconds` of audio starting at `offset` into the muxer; throws if the encoder fails. */
async function muxAudio(muxer: AnyMuxer, audio: AudioBuffer, codec: string, channels: number, offset: number, seconds: number): Promise<void> {
  const sampleRate = 48_000;
  let failure: Error | null = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => (failure = e instanceof Error ? e : new Error(String(e))),
  });
  enc.configure({ codec, sampleRate, numberOfChannels: channels, bitrate: 160_000 });
  const first = Math.min(audio.length, Math.round(offset * sampleRate));
  const total = Math.min(audio.length - first, Math.round(seconds * sampleRate));
  const block = 4800;
  for (let start = 0; start < total; start += block) {
    const n = Math.min(block, total - start);
    const data = new Float32Array(n * channels);
    for (let c = 0; c < channels; c++)
      data.set(audio.getChannelData(Math.min(c, audio.numberOfChannels - 1)).subarray(first + start, first + start + n), c * n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: channels, timestamp: Math.round((start / sampleRate) * 1e6), data });
    enc.encode(ad);
    ad.close();
    if (failure) break;
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure;
}

/** MP4 (H.264 + AAC/Opus) or WebM (VP9 + Opus) via WebCodecs. `audioOffset` trims the source audio. */
export async function encodeVideo(
  fmt: VideoFormat,
  src: FrameStream,
  scale: number,
  onProgress: Progress,
  signal: AbortSignal,
  audio: AudioBuffer | null = null,
  audioOffset = 0,
): Promise<Blob> {
  if (!videoSupported()) throw new Error('Video export needs WebCodecs (Chrome, Edge, Safari 17+, Firefox 130+).');
  const it = src.frames[Symbol.asyncIterator]();
  const firstRes = await it.next();
  if (firstRes.done) throw new Error('Nothing to export');
  const first = upscale(firstRes.value, scale, true);
  const { width, height } = first;
  // dithered content is all high-frequency detail; give the encoder plenty of bits
  const bitrate = Math.min(60_000_000, Math.max(2_000_000, width * height * src.fps * 0.5));
  const video = await pickVideo(fmt, width, height, bitrate, src.fps);
  const channels = audio ? Math.min(2, audio.numberOfChannels) : 0;
  const aud = audio ? await pickAudio(fmt, 48_000, channels) : null;

  const muxer: AnyMuxer =
    fmt === 'mp4'
      ? new Mp4Muxer({
          target: new Mp4Target(),
          video: { codec: video.mux as 'avc', width, height, frameRate: src.fps },
          audio: aud ? { codec: aud.mux as 'aac' | 'opus', sampleRate: 48_000, numberOfChannels: channels } : undefined,
          fastStart: 'in-memory',
          firstTimestampBehavior: 'offset',
        })
      : new WebmMuxer({
          target: new WebmTarget(),
          video: { codec: video.mux, width, height, frameRate: src.fps },
          audio: aud ? { codec: aud.mux, sampleRate: 48_000, numberOfChannels: channels } : undefined,
          firstTimestampBehavior: 'offset',
        });
  if (audio && aud) await muxAudio(muxer, audio, aud.config, channels, audioOffset, src.count / src.fps);

  let failure: Error | null = null;
  // H.264 encoders may emit B-frames: chunks arrive in decode order with presentation
  // timestamps out of order. MP4 needs explicit decode timestamps for that, so MP4
  // chunks are collected and muxed after encoding (see muxReordered).
  const pending: { chunk: EncodedVideoChunk; meta?: EncodedVideoChunkMetadata }[] = [];
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (fmt === 'mp4') return void pending.push({ chunk, meta });
      try {
        muxer.addVideoChunk(chunk, meta);
      } catch (e) {
        // never ship a file with silently dropped frames
        failure ??= e instanceof Error ? e : new Error(String(e));
      }
    },
    error: (e) => (failure = e instanceof Error ? e : new Error(String(e))),
  });
  encoder.configure({ codec: video.config, width, height, bitrate, framerate: src.fps, latencyMode: 'quality' });
  const frameDur = 1_000_000 / src.fps;
  const keyEvery = Math.max(1, Math.round(src.fps * 2));
  const push = (f: Frame, i: number) => {
    const vf = new VideoFrame(frameCanvas(f), { timestamp: Math.round(i * frameDur), duration: Math.round(frameDur) });
    encoder.encode(vf, { keyFrame: i % keyEvery === 0 });
    vf.close();
  };
  try {
    push(first, 0);
    onProgress(1, src.count);
    let i = 1;
    for (let r = await it.next(); !r.done; r = await it.next()) {
      if (signal.aborted) throw aborted();
      if (failure) throw failure;
      push(upscale(r.value, scale, true), i);
      // keep the encoder queue short so memory stays bounded
      while (encoder.encodeQueueSize > 8) await new Promise((res) => setTimeout(res, 5));
      onProgress(++i, src.count);
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    await it.return?.();
  }
  if (fmt === 'mp4') muxReordered(muxer, pending);
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: fmt === 'mp4' ? 'video/mp4' : 'video/webm' });
}

/**
 * Adds chunks that may be in decode order (B-frames) to an MP4 muxer.
 * Decode timestamps are the sorted presentation timestamps; presentation times
 * are shifted by the largest reorder gap so every composition offset is ≥ 0.
 * With no reordering this is the same as adding chunks as-is.
 */
export function muxReordered(
  muxer: Pick<AnyMuxer, 'addVideoChunk'>,
  chunks: { chunk: EncodedVideoChunk; meta?: EncodedVideoChunkMetadata }[],
): void {
  const pts = chunks.map((c) => c.chunk.timestamp);
  const dts = [...pts].sort((a, b) => a - b);
  const shift = Math.max(0, ...pts.map((p, k) => dts[k] - p));
  chunks.forEach(({ chunk, meta }, k) => muxer.addVideoChunk(chunk, meta, pts[k] + shift, pts[k] + shift - dts[k]));
}

/**
 * Renders frames with up to `ahead` renders in flight while yielding them in order.
 * `prepare` runs sequentially (e.g. video seeks); `render` may run in parallel.
 */
export async function* orderedFrames<T>(
  count: number,
  ahead: number,
  prepare: (i: number) => Promise<T>,
  render: (prepared: T, i: number) => Promise<Frame>,
  signal: AbortSignal,
): AsyncGenerator<Frame> {
  const inflight: Promise<Frame>[] = [];
  let next = 0;
  const launch = async () => {
    const prepared = await prepare(next);
    inflight.push(render(prepared, next));
    next++;
  };
  try {
    while (next < count && inflight.length < ahead) await launch();
    while (inflight.length) {
      if (signal.aborted) throw aborted();
      const f = await inflight.shift()!;
      if (next < count) await launch();
      yield f;
    }
  } finally {
    // let stragglers settle so their errors aren't reported as unhandled
    await Promise.allSettled(inflight);
  }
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
