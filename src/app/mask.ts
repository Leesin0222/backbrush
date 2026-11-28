import type { App } from './app';

export type MaskOutside = 'original' | 'transparent';

const MAX_MASK = 2048;

/**
 * A paintable region mask over the source image. Opaque = dithered; clear = the
 * untouched source shows through (or transparency). Stored at source aspect,
 * capped at 2048 px, and resampled to whatever resolution a render needs.
 */
export class MaskController {
  canvas: HTMLCanvasElement | null = null;
  painting = false;
  /** Brush diameter in screen pixels. */
  brush = 48;
  /** 'dither' paints the effect in; 'keep' paints the original back. */
  mode: 'dither' | 'keep' = 'keep';
  invert = false;
  outside: MaskOutside = 'original';
  version = 0;
  private overlay: HTMLCanvasElement | null = null;
  private overlayVersion = -1;
  private cache: { key: string; data: Uint8Array } | null = null;
  private last: { x: number; y: number } | null = null;

  constructor(private app: App) {}

  get active(): boolean {
    return this.canvas !== null;
  }

  /** Creates a fully-dithered mask sized to the current source. */
  private ensure(): HTMLCanvasElement {
    if (this.canvas) return this.canvas;
    const { width, height } = this.app.source;
    const k = Math.min(1, MAX_MASK / Math.max(width, height, 1));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(width * k));
    c.height = Math.max(1, Math.round(height * k));
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    this.canvas = c;
    this.bump();
    return c;
  }

  private bump(): void {
    this.version++;
    this.cache = null;
    this.app.requestRender();
    this.app.viewer.requestDraw();
  }

  setPainting(on: boolean): void {
    this.painting = on;
    if (on) this.ensure();
    this.app.viewer.setPaint(on ? this : null);
    this.app.refresh(true);
  }

  setInvert(on: boolean): void {
    this.invert = on;
    this.bump();
  }

  clear(): void {
    this.canvas = null;
    this.setPainting(false);
    this.bump();
  }

  fill(on: boolean): void {
    const c = this.ensure();
    const g = c.getContext('2d')!;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, c.width, c.height);
    if (on) {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
    }
    this.bump();
  }

  /** Brush stroke in source-image coordinates. `zoom` converts the screen brush size. */
  stroke(x: number, y: number, zoom: number, start: boolean): void {
    const c = this.ensure();
    const g = c.getContext('2d')!;
    const k = c.width / this.app.source.width;
    const px = x * k;
    const py = y * k;
    g.globalCompositeOperation = this.mode === 'dither' ? 'source-over' : 'destination-out';
    g.strokeStyle = g.fillStyle = '#fff';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = Math.max(1, (this.brush / zoom) * k);
    if (start || !this.last) {
      g.beginPath();
      g.arc(px, py, g.lineWidth / 2, 0, Math.PI * 2);
      g.fill();
    } else {
      g.beginPath();
      g.moveTo(this.last.x, this.last.y);
      g.lineTo(px, py);
      g.stroke();
    }
    this.last = { x: px, y: py };
    this.bump();
  }

  endStroke(): void {
    this.last = null;
  }

  /** Mask bytes (0..255 per pixel) at a render resolution, honouring `invert`. */
  bytes(w: number, h: number): Uint8Array | undefined {
    if (!this.canvas) return undefined;
    const key = `${this.version}:${w}x${h}:${this.invert}`;
    if (this.cache?.key === key) return this.cache.data;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.imageSmoothingEnabled = true;
    g.drawImage(this.canvas, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    const data = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) data[i] = this.invert ? 255 - px[i * 4 + 3] : px[i * 4 + 3];
    this.cache = { key, data };
    return data;
  }

  /** Red tint over the areas that keep the original, for display while painting. */
  overlayCanvas(): HTMLCanvasElement | null {
    if (!this.canvas) return null;
    if (this.overlay && this.overlayVersion === this.version) return this.overlay;
    const c = this.overlay ?? document.createElement('canvas');
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const g = c.getContext('2d')!;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = 'rgba(255, 64, 96, 0.45)';
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = this.invert ? 'destination-in' : 'destination-out';
    g.drawImage(this.canvas, 0, 0);
    this.overlay = c;
    this.overlayVersion = this.version;
    return c;
  }

  /** For projects. */
  toDataUrl(): string | null {
    return this.canvas ? this.canvas.toDataURL('image/png') : null;
  }

  async load(dataUrl: string | null | undefined, opts?: { invert?: boolean; outside?: MaskOutside }): Promise<void> {
    if (opts?.invert !== undefined) this.invert = opts.invert;
    if (opts?.outside) this.outside = opts.outside;
    if (!dataUrl) {
      this.canvas = null;
      this.bump();
      return;
    }
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')!.drawImage(img, 0, 0);
    this.canvas = c;
    this.bump();
  }

  /** Forget the mask when the source changes shape. */
  reset(): void {
    this.canvas = null;
    this.painting = false;
    this.app.viewer.setPaint(null);
    this.bump();
  }
}
