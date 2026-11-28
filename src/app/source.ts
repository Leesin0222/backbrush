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
  el: HTMLCanvasElement | HTMLImageElement | ImageBitmap | HTMLVideoElement | null = null;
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
    this.version++;
  }

  loadDemo(): void {
    this.reset();
    this.el = makeDemoImage();
    this.kind = 'image';
    this.name = 'backbrush-demo';
    this.width = this.el.width;
    this.height = this.el.height;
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

/** A procedural scene with gradients, highlights and fine detail — good for showing off dithers. */
function makeDemoImage(): HTMLCanvasElement {
  const W = 1200;
  const H = 800;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;

  const sky = g.createLinearGradient(0, 0, 0, H * 0.7);
  sky.addColorStop(0, '#0d1b3d');
  sky.addColorStop(0.45, '#6a3f8f');
  sky.addColorStop(0.75, '#f07a5a');
  sky.addColorStop(1, '#ffd38a');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);

  // stars
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 220; i++) {
    const y = rnd() * H * 0.45;
    g.fillStyle = `rgba(255,255,255,${0.3 + rnd() * 0.7 * (1 - y / (H * 0.45))})`;
    const r = rnd() * 1.8 + 0.4;
    g.beginPath();
    g.arc(rnd() * W, y, r, 0, Math.PI * 2);
    g.fill();
  }

  // sun
  const sun = g.createRadialGradient(W * 0.62, H * 0.52, 10, W * 0.62, H * 0.52, 260);
  sun.addColorStop(0, 'rgba(255,250,220,1)');
  sun.addColorStop(0.35, 'rgba(255,200,120,0.95)');
  sun.addColorStop(0.36, 'rgba(255,160,100,0.5)');
  sun.addColorStop(1, 'rgba(255,120,80,0)');
  g.fillStyle = sun;
  g.fillRect(0, 0, W, H);

  // mountain layers
  const layers = [
    { y: 0.58, amp: 90, col: '#5b3a74', seed: 1.3 },
    { y: 0.66, amp: 70, col: '#3a2550', seed: 2.7 },
    { y: 0.75, amp: 50, col: '#1f1530', seed: 4.1 },
  ];
  for (const L of layers) {
    g.fillStyle = L.col;
    g.beginPath();
    g.moveTo(0, H);
    for (let x = 0; x <= W; x += 6) {
      const y =
        H * L.y -
        L.amp * (0.55 * Math.sin(x * 0.006 + L.seed) + 0.3 * Math.sin(x * 0.017 + L.seed * 2) + 0.15 * Math.sin(x * 0.05 + L.seed * 3));
      g.lineTo(x, y);
    }
    g.lineTo(W, H);
    g.closePath();
    g.fill();
  }

  // floor grid
  g.save();
  g.beginPath();
  g.rect(0, H * 0.8, W, H * 0.2);
  g.clip();
  g.fillStyle = '#120a1c';
  g.fillRect(0, H * 0.8, W, H * 0.2);
  g.strokeStyle = 'rgba(255,120,200,0.8)';
  g.lineWidth = 2;
  for (let i = -20; i <= 20; i++) {
    g.beginPath();
    g.moveTo(W / 2 + i * 30, H * 0.8);
    g.lineTo(W / 2 + i * 220, H);
    g.stroke();
  }
  for (let k = 0; k < 9; k++) {
    const y = H * 0.8 + Math.pow(k / 8, 2) * H * 0.2;
    g.globalAlpha = 0.3 + 0.7 * (k / 8);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y);
    g.stroke();
  }
  g.restore();

  // shaded sphere
  const sx = W * 0.25;
  const sy = H * 0.5;
  const sr = 130;
  const ball = g.createRadialGradient(sx - 45, sy - 55, 8, sx, sy, sr);
  ball.addColorStop(0, '#ffffff');
  ball.addColorStop(0.25, '#9fe3ff');
  ball.addColorStop(0.7, '#2b6fb3');
  ball.addColorStop(1, '#0a1a33');
  g.fillStyle = ball;
  g.beginPath();
  g.arc(sx, sy, sr, 0, Math.PI * 2);
  g.fill();

  // gray ramp
  const ramp = g.createLinearGradient(40, 0, W - 40, 0);
  ramp.addColorStop(0, '#000');
  ramp.addColorStop(1, '#fff');
  g.fillStyle = ramp;
  g.fillRect(40, H - 46, W - 80, 22);

  g.fillStyle = '#ffffff';
  g.font = '700 64px ui-monospace, Menlo, monospace';
  g.textAlign = 'right';
  g.fillText('BACKBRUSH', W - 48, 96);
  g.font = '400 20px ui-monospace, Menlo, monospace';
  g.globalAlpha = 0.75;
  g.fillText('drop an image or video anywhere', W - 50, 128);
  g.globalAlpha = 1;
  return c;
}
