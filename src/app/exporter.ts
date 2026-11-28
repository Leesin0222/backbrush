import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { zipSync } from 'fflate';
import type { Frame } from '../engine/effects';
import { flatten, upscale } from '../engine/frame';
import { GifWriter } from '../engine/gif';
import { frameToSvg } from '../engine/svg';

export { upscale };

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
  /** Keep the source video's audio in MP4 exports. */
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

export async function copyToClipboard(f: Frame, scale: number): Promise<void> {
  const blob = await encodeStill(f, { format: 'png', scale, quality: 1, svgTransparent: false, svgDarkestOnly: false });
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

export interface FrameSource {
  count: number;
  fps: number;
  /** Produces the i-th fully rendered frame. */
  get(i: number): Promise<Frame>;
}

export type Progress = (done: number, total: number) => void;

export async function encodeGif(src: FrameSource, scale: number, onProgress: Progress, signal: AbortSignal): Promise<Blob> {
  const gif = new GifWriter(true);
  const delay = 1000 / src.fps;
  for (let i = 0; i < src.count; i++) {
    if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
    gif.add(upscale(await src.get(i), scale), delay);
    onProgress(i + 1, src.count);
  }
  return new Blob([gif.finish() as BlobPart], { type: 'image/gif' });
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

interface AudioPlan {
  config: AudioEncoderConfig;
  mux: 'aac' | 'opus';
}

async function pickAudioCodec(sampleRate: number, numberOfChannels: number): Promise<AudioPlan | null> {
  if (typeof AudioEncoder === 'undefined') return null;
  const candidates: AudioPlan[] = [
    { config: { codec: 'mp4a.40.2', sampleRate, numberOfChannels, bitrate: 160_000 }, mux: 'aac' },
    { config: { codec: 'opus', sampleRate, numberOfChannels, bitrate: 160_000 }, mux: 'opus' },
  ];
  for (const c of candidates) {
    try {
      if ((await AudioEncoder.isConfigSupported(c.config)).supported) return c;
    } catch {
      /* try next */
    }
  }
  return null;
}

/** Encodes the first `seconds` of audio into the muxer; throws if the encoder fails. */
async function muxAudio(muxer: Muxer<ArrayBufferTarget>, audio: AudioBuffer, plan: AudioPlan, seconds: number): Promise<void> {
  const { sampleRate, numberOfChannels } = plan.config;
  let failure: Error | null = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => (failure = e instanceof Error ? e : new Error(String(e))),
  });
  enc.configure(plan.config);
  const total = Math.min(audio.length, Math.round(seconds * sampleRate));
  const block = 4800;
  for (let start = 0; start < total; start += block) {
    const n = Math.min(block, total - start);
    const data = new Float32Array(n * numberOfChannels);
    for (let c = 0; c < numberOfChannels; c++) data.set(audio.getChannelData(Math.min(c, audio.numberOfChannels - 1)).subarray(start, start + n), c * n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels, timestamp: Math.round((start / sampleRate) * 1e6), data });
    enc.encode(ad);
    ad.close();
    if (failure) break;
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure;
}

export async function encodeMp4(
  src: FrameSource,
  scale: number,
  onProgress: Progress,
  signal: AbortSignal,
  audio: AudioBuffer | null = null,
): Promise<Blob> {
  if (!mp4Supported()) throw new Error('MP4 export needs WebCodecs (Chrome, Edge, Safari 17+, Firefox 130+).');
  const first = upscale(await src.get(0), scale, true);
  const { width, height } = first;
  // dithered content is all high-frequency detail; give the encoder plenty of bits
  const bitrate = Math.min(60_000_000, Math.max(2_000_000, width * height * src.fps * 0.5));
  const codec = await pickAvcCodec(width, height, bitrate, src.fps);
  const plan = audio ? await pickAudioCodec(48_000, Math.min(2, audio.numberOfChannels)) : null;
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height, frameRate: src.fps },
    audio: plan ? { codec: plan.mux, sampleRate: 48_000, numberOfChannels: plan.config.numberOfChannels } : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });
  if (audio && plan) await muxAudio(muxer, audio, plan, src.count / src.fps);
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
