import sampleUrl from '../assets/sample.jpg';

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
  detectFps(): Promise<number> {
    const v = this.video;
    if (!v || this.kind !== 'video') return Promise.resolve(0);
    if (!('requestVideoFrameCallback' in v)) return this.detectFpsByCounting(v);
    const version = this.version;
    return new Promise((resolve) => {
      const steps: number[] = [];
      let last = -1;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        const step = Math.min(...steps.filter((d) => d > 0.004));
        const fps = snapFps(Number.isFinite(step) ? 1 / step : 0);
        if (version === this.version) this.fps = fps;
        resolve(fps);
      };
      const cb = (_now: number, meta: VideoFrameCallbackMetadata) => {
        if (finished || version !== this.version) return finish();
        if (last >= 0) steps.push(meta.mediaTime - last);
        last = meta.mediaTime;
        if (steps.length >= 16) finish();
        else v.requestVideoFrameCallback(cb);
      };
      v.requestVideoFrameCallback(cb);
      setTimeout(finish, 3000);
    });
  }

  /** Current frame scaled to exactly w×h (not cached; used for thumbnails). */
  grabAt(w: number, h: number): Grab | null {
    if (!this.el || !this.width) return null;
    return drawScaled(this.el, w, h, this.scratch, this.sctx);
  }

  /**
   * Fallback for browsers without requestVideoFrameCallback (Firefox): count decoded
   * frames over a stretch of playback.
   */
  private detectFpsByCounting(v: HTMLVideoElement): Promise<number> {
    const quality = () => v.getVideoPlaybackQuality?.().totalVideoFrames ?? NaN;
    const version = this.version;
    const f0 = quality();
    const t0 = v.currentTime;
    if (!Number.isFinite(f0)) return Promise.resolve(0);
    return new Promise((resolve) => {
      setTimeout(() => {
        const frames = quality() - f0;
        const secs = v.currentTime - t0;
        if (version !== this.version || frames < 6 || secs <= 0.2) return resolve(0);
        const fps = snapFps(frames / secs);
        this.fps = fps;
        resolve(fps);
      }, 1200);
    });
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

/** Rounds a measured rate to the nearest common video frame rate. */
function snapFps(fps: number): number {
  if (!fps) return 0;
  const common = [12, 15, 23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];
  return common.find((c) => Math.abs(c - fps) / c < 0.04) ?? Math.round(fps);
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
    v.src = url;
    v.addEventListener('loadeddata', () => resolve(v), { once: true });
    v.addEventListener('error', () => reject(new Error('This video format is not supported by your browser.')), { once: true });
  });
}
