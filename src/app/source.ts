import sampleUrl from '../assets/sample.jpg';
import { blobSource, containerFps } from '../engine/container';

export type SourceKind = 'image' | 'video' | 'camera';

export interface Grab {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Owns the current input (still image, video file or webcam) and produces downscaled frames. */
export class Source {
  kind: SourceKind = 'image';
  name = 'demo';
  width = 0;
  height = 0;
  /** Bumped whenever the content changes, for caching. */
  version = 0;
  /** Detected frame rate of a video source (0 when unknown). */
  fps = 0;
  el: HTMLCanvasElement | HTMLImageElement | ImageBitmap | HTMLVideoElement | null = null;
  /** Original bytes of the source (for projects and audio). Null for the camera. */
  file: Blob | null = null;
  private url: string | null = null;
  private stream: MediaStream | null = null;
  private scratch = document.createElement('canvas');
  private sctx = this.scratch.getContext('2d', { willReadFrequently: true })!;
  /** Small LRU of downscaled stills (full-res preview, draft preview, gallery). */
  private cache = new Map<string, Grab>();

  get video(): HTMLVideoElement | null {
    return this.el instanceof HTMLVideoElement ? this.el : null;
  }

  get isTemporal(): boolean {
    return this.kind !== 'image';
  }

  get duration(): number {
    const v = this.video;
    return v && Number.isFinite(v.duration) ? v.duration : 0;
  }

  private reset(): void {
    this.video?.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.url = null;
    this.stream = null;
    this.cache.clear();
    this.file = null;
    this.fps = 0;
    this.version++;
  }

  /** Built-in sample (rendered by scripts/render-sample.mjs). */
  async loadDemo(): Promise<void> {
    const blob = await (await fetch(sampleUrl)).blob();
    const bmp = await createImageBitmap(blob);
    this.reset();
    this.el = bmp;
    this.file = blob;
    this.kind = 'image';
    this.name = 'backbrush-sample';
    this.width = bmp.width;
    this.height = bmp.height;
  }

  async loadFile(file: File): Promise<void> {
    if (file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/i.test(file.name)) {
      const url = URL.createObjectURL(file);
      const video = await loadVideo(url);
      this.reset();
      this.url = url;
      this.el = video;
      this.kind = 'video';
    } else {
      const bmp = await createImageBitmap(file);
      this.reset();
      this.el = bmp;
      this.kind = 'image';
    }
    this.name = file.name;
    this.file = file;
    this.width = this.el instanceof HTMLVideoElement ? this.el.videoWidth : this.el.width;
    this.height = this.el instanceof HTMLVideoElement ? this.el.videoHeight : this.el.height;
  }

  async startCamera(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await new Promise<void>((r) => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', () => r(), { once: true })));
    this.reset();
    this.stream = stream;
    this.el = video;
    this.kind = 'camera';
    this.name = 'camera';
    this.width = video.videoWidth;
    this.height = video.videoHeight;
  }

  /** Processing resolution for a given pixel size, capped at `maxSize` on the long side. */
  processSize(pixelSize: number, maxSize: number): { width: number; height: number } {
    let w = Math.max(1, Math.round(this.width / pixelSize));
    let h = Math.max(1, Math.round(this.height / pixelSize));
    const long = Math.max(w, h);
    if (long > maxSize) {
      w = Math.max(1, Math.round((w * maxSize) / long));
      h = Math.max(1, Math.round((h * maxSize) / long));
    }
    return { width: w, height: h };
  }

  /** Downscales the current frame. Still images are cached per size. */
  grab(pixelSize: number, maxSize: number, divisor = 1): Grab | null {
    if (!this.el || !this.width) return null;
    const full = this.processSize(pixelSize, maxSize);
    const width = Math.max(1, Math.round(full.width / divisor));
    const height = Math.max(1, Math.round(full.height / divisor));
    const key = `${this.version}:${width}x${height}`;
    if (this.kind === 'image') {
      const hit = this.cache.get(key);
      if (hit) return hit;
    }
    const grab = drawScaled(this.el, width, height, this.scratch, this.sctx);
    if (this.kind === 'image') {
      this.cache.set(key, grab);
      if (this.cache.size > 3) this.cache.delete(this.cache.keys().next().value!);
    }
    return grab;
  }

  /**
   * Measures a playing video's frame rate from requestVideoFrameCallback timestamps.
   * Uses the smallest frame-to-frame step, which is robust to dropped frames.
   */
  /**
   * Finds a video's frame rate: from the container header when possible, otherwise
   * by measuring playback. The playback estimate combines two measurements:
   * - decoded frames per second of media time (counts every frame, but is off by ±1
   *   frame at each end of the window), and
   * - requestVideoFrameCallback media timestamps, which are exact multiples of the
   *   frame duration but skip frames when the page can't paint fast enough.
   * Among common rates, keep those the timestamps agree with and pick the one closest
   * to the count.
   */
  async detectFps(): Promise<number> {
    const v = this.video;
    if (!v || this.kind !== 'video') return 0;
    const version = this.version;
    // the container header is exact and doesn't depend on decode speed
    if (this.file) {
      const fromHeader = await containerFps(blobSource(this.file));
      if (version !== this.version) return 0;
      if (fromHeader > 0) {
        this.fps = fromHeader;
        return fromHeader;
      }
    }
    const hasCallbacks = 'requestVideoFrameCallback' in v;
    const [counted, steps] = await Promise.all([countFrames(v, hasCallbacks ? 1500 : 2600), frameSteps(v, 1500)]);
    if (version !== this.version) return 0;
    // timestamps are millisecond-rounded, so allow a little slack (but not enough to confuse 24 with 25)
    const fits = (c: number) => steps.length >= 4 && steps.every((st) => Math.round(st * c) >= 1 && Math.abs(st * c - Math.round(st * c)) < 0.025);
    let fps = 0;
    if (counted > 0) {
      const consistent = COMMON_FPS.filter(fits);
      fps = consistent.length
        ? consistent.reduce((a, b) => (Math.abs(b - counted) < Math.abs(a - counted) ? b : a))
        : snapFps(counted);
    } else if (steps.length) {
      fps = snapFps(1 / Math.min(...steps));
    }
    this.fps = fps;
    return fps;
  }

  /** Any image (e.g. a decoded VideoFrame) scaled to this source's processing size. */
  grabFrom(el: CanvasImageSource, pixelSize: number, maxSize: number): Grab {
    const { width, height } = this.processSize(pixelSize, maxSize);
    return drawScaled(el, width, height, this.scratch, this.sctx);
  }

  /** Current frame scaled to exactly w×h (not cached; used for thumbnails). */
  grabAt(w: number, h: number): Grab | null {
    if (!this.el || !this.width) return null;
    return drawScaled(this.el, w, h, this.scratch, this.sctx);
  }

  seek(t: number): Promise<void> {
    const v = this.video;
    if (!v || this.kind !== 'video') return Promise.resolve();
    return new Promise((resolve) => {
      const target = Math.max(0, Math.min(t, Math.max(0, v.duration - 0.001)));
      if (Math.abs(v.currentTime - target) < 1e-4 && v.readyState >= 2) return resolve();
      const done = () => {
        v.removeEventListener('seeked', done);
        resolve();
      };
      v.addEventListener('seeked', done);
      v.currentTime = target;
    });
  }
}

const COMMON_FPS = [12, 15, 23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];

/** Rounds a measured rate to the nearest common video frame rate. */
function snapFps(fps: number): number {
  if (!fps) return 0;
  return COMMON_FPS.find((c) => Math.abs(c - fps) / c < 0.04) ?? Math.round(fps);
}

/** Decoded frames per second of media time, summed over intervals that didn't loop back. */
function countFrames(v: HTMLVideoElement, windowMs: number): Promise<number> {
  const read = () => ({ f: v.getVideoPlaybackQuality?.().totalVideoFrames ?? NaN, t: v.currentTime });
  if (!Number.isFinite(read().f)) return Promise.resolve(0);
  return new Promise((resolve) => {
    let prev = read();
    let frames = 0;
    let secs = 0;
    const timer = setInterval(() => {
      const now = read();
      if (now.t > prev.t && now.f >= prev.f) {
        frames += now.f - prev.f;
        secs += now.t - prev.t;
      }
      prev = now;
    }, 150);
    setTimeout(() => {
      clearInterval(timer);
      resolve(frames >= 6 && secs > 0.3 ? frames / secs : 0);
    }, windowMs);
  });
}

/** Media-time gaps between presented frames, from requestVideoFrameCallback. */
function frameSteps(v: HTMLVideoElement, windowMs: number): Promise<number[]> {
  if (!('requestVideoFrameCallback' in v)) return Promise.resolve([]);
  return new Promise((resolve) => {
    const steps: number[] = [];
    let last = -1;
    let done = false;
    const cb = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (done) return;
      const d = meta.mediaTime - last;
      if (last >= 0 && d > 0.004) steps.push(d); // skip loop wraps and repeats
      last = meta.mediaTime;
      v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
    setTimeout(() => {
      done = true;
      resolve(steps);
    }, windowMs);
  });
}

function drawScaled(
  el: CanvasImageSource,
  w: number,
  h: number,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
): Grab {
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(el, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: img.data };
}

/** Decodes an image file into RGBA at a given processing size (used for batch). */
export async function grabFile(file: File, pixelSize: number, maxSize: number): Promise<Grab> {
  const bmp = await createImageBitmap(file);
  let w = Math.max(1, Math.round(bmp.width / pixelSize));
  let h = Math.max(1, Math.round(bmp.height / pixelSize));
  const long = Math.max(w, h);
  if (long > maxSize) {
    w = Math.max(1, Math.round((w * maxSize) / long));
    h = Math.max(1, Math.round((h * maxSize) / long));
  }
  const c = document.createElement('canvas');
  const g = drawScaled(bmp, w, h, c, c.getContext('2d', { willReadFrequently: true })!);
  bmp.close();
  return g;
}

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = 'auto';
    // Metadata is enough to size everything; the first frame arrives once playback starts.
    // (Waiting for `loadeddata` can take many seconds in Safari on a busy machine.)
    v.addEventListener('loadedmetadata', () => resolve(v), { once: true });
    v.addEventListener('error', () => reject(new Error('This video format is not supported by your browser.')), { once: true });
    v.src = url;
    v.load();
  });
}
