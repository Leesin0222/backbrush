import { bytesSource, blobSource, type ByteSource } from '../engine/container';
import { demuxVideo, type VideoTrack } from '../engine/demux';

/** Files up to this size are read into memory once; larger ones are read per frame. */
const IN_MEMORY_LIMIT = 512 * 1024 * 1024;

/**
 * Decodes a video file's frames with WebCodecs, for exports. Unlike seeking a <video>
 * element, every frame is exact and decoding runs as fast as the hardware allows.
 */
export class FrameReader {
  private constructor(
    private readonly src: ByteSource,
    private readonly track: VideoTrack,
    private readonly config: VideoDecoderConfig,
  ) {}

  /** Null when the container or codec isn't supported here (callers fall back to seeking). */
  static async open(file: Blob): Promise<FrameReader | null> {
    if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') return null;
    const track = await demuxVideo(blobSource(file));
    if (!track) return null;
    const config: VideoDecoderConfig = {
      codec: track.codec,
      codedWidth: track.width || undefined,
      codedHeight: track.height || undefined,
      description: track.description,
    };
    try {
      if (!(await VideoDecoder.isConfigSupported(config)).supported) return null;
    } catch {
      return null;
    }
    const src = file.size <= IN_MEMORY_LIMIT ? bytesSource(new Uint8Array(await file.arrayBuffer())) : blobSource(file);
    return new FrameReader(src, track, config);
  }

  get codec(): string {
    return this.track.codec;
  }

  /**
   * For each requested time (seconds, ascending) yields the frame on screen at that
   * moment. A yielded frame stays valid only until the next iteration.
   */
  async *at(times: number[]): AsyncGenerator<VideoFrame> {
    const samples = this.track.samples;
    if (!times.length || !samples.length) return;
    // start decoding from the last keyframe at or before the first requested time
    const first = times[0] * 1e6 + 500;
    let start = 0;
    for (let i = 0; i < samples.length; i++) if (samples[i].key && samples[i].pts <= first) start = i;

    const ready: VideoFrame[] = [];
    let failure: Error | null = null;
    const decoder = new VideoDecoder({
      output: (f) => {
        // outputs arrive in presentation order
        ready.push(f);
      },
      error: (e) => (failure = e instanceof Error ? e : new Error(String(e))),
    });
    decoder.configure(this.config);
    let next = start;
    let flushing: Promise<void> | null = null;
    let flushed = false;
    let current: VideoFrame | null = null;
    const yieldToDecoder = () => new Promise((r) => setTimeout(r, 0));

    try {
      for (const t of times) {
        const target = t * 1e6 + 500;
        for (;;) {
          if (failure) throw failure;
          while (ready.length && ready[0].timestamp <= target) {
            current?.close();
            current = ready.shift()!;
          }
          if (ready.length || flushed) break; // the next frame is later, or nothing is left
          if (next < samples.length) {
            if (decoder.decodeQueueSize > 6) {
              await yieldToDecoder();
              continue;
            }
            const s = samples[next++];
            const data = await this.src.read(s.offset, s.offset + s.size);
            decoder.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.pts, duration: s.duration || undefined, data }));
            if (decoder.decodeQueueSize > 2) await yieldToDecoder();
          } else {
            flushing ??= decoder.flush().then(() => void (flushed = true));
            await Promise.race([flushing, yieldToDecoder()]);
          }
        }
        // before the first frame (e.g. a start offset): show the first one
        if (!current && ready.length) current = ready.shift()!;
        if (current) yield current;
      }
    } finally {
      current?.close();
      for (const f of ready) f.close();
      if (decoder.state !== 'closed') decoder.close();
    }
  }
}
