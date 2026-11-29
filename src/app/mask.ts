import { boxBlur } from '../engine/blur';
import { floodSelect, lumaSelect } from '../engine/selection';
import type { App } from './app';

export type MaskOutside = 'original' | 'transparent';
export type MaskTool = 'brush' | 'wand';

const MAX_MASK = 2048;
const UNDO_DEPTH = 12;

/**
 * A paintable region mask over the source image. Opaque = dithered; clear = the
 * untouched source shows through (or transparency). Stored at source aspect,
 * capped at 2048 px, and resampled to whatever resolution a render needs.
 */
export class MaskController {
  canvas: HTMLCanvasElement | null = null;
  painting = false;
  tool: MaskTool = 'brush';
  /** Brush diameter in screen pixels. */
  brush = 48;
  /** 0 = very soft edge, 1 = hard edge. */
  hardness = 0.8;
  /** Edge blur applied to the whole mask, in source pixels. */
  feather = 0;
  /** Magic wand colour tolerance, 0..1. */
  tolerance = 0.12;
  /** 'dither' paints the effect in; 'keep' paints the original back. */
  mode: 'dither' | 'keep' = 'keep';
  invert = false;
  outside: MaskOutside = 'original';
  version = 0;
  private overlay: HTMLCanvasElement | null = null;
  private overlayVersion = -1;
  private cache: { key: string; data: Uint8Array } | null = null;
  private last: { x: number; y: number } | null = null;
  /** Alpha-only snapshots (one byte per mask pixel) for undo/redo. */
  private undoStack: Uint8Array[] = [];
  private redoStack: Uint8Array[] = [];

  constructor(private app: App) {}

  get active(): boolean {
    return this.canvas !== null;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Creates a fully-dithered mask sized to the current source. */
  private ensure(): HTMLCanvasElement {
    if (this.canvas) return this.canvas;
    const { width, height } = this.app.source;
    const k = Math.min(1, MAX_MASK / Math.max(width, height, 1));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(width * k));
    c.height = Math.max(1, Math.round(height * k));
    const g = c.getContext('2d', { willReadFrequently: true })!;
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

  // ───────────── undo ─────────────

  private alpha(): Uint8Array {
    const c = this.canvas!;
    const px = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
    const a = new Uint8Array(c.width * c.height);
    for (let i = 0; i < a.length; i++) a[i] = px[i * 4 + 3];
    return a;
  }

  private setAlpha(a: Uint8Array): void {
    const c = this.canvas!;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    const img = g.createImageData(c.width, c.height);
    for (let i = 0; i < a.length; i++) {
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
      img.data[i * 4 + 3] = a[i];
    }
    g.putImageData(img, 0, 0);
    this.bump();
  }

  /** Call before any edit so it can be undone. */
  private checkpoint(): void {
    this.ensure();
    this.undoStack.push(this.alpha());
    if (this.undoStack.length > UNDO_DEPTH) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev || !this.canvas) return;
    this.redoStack.push(this.alpha());
    this.setAlpha(prev);
    this.app.refresh(true);
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next || !this.canvas) return;
    this.undoStack.push(this.alpha());
    this.setAlpha(next);
    this.app.refresh(true);
  }

  // ───────────── editing ─────────────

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

  setFeather(px: number): void {
    this.feather = px;
    this.bump();
  }

  clear(): void {
    this.canvas = null;
    this.undoStack = [];
    this.redoStack = [];
    this.setPainting(false);
    this.bump();
  }

  fill(on: boolean): void {
    this.checkpoint();
    const c = this.canvas!;
    const g = c.getContext('2d')!;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, c.width, c.height);
    if (on) {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
    }
    this.bump();
    this.app.refresh(true);
  }

  /** Source pixels at mask resolution (for selection tools). */
  private sourcePixels(): { data: Uint8ClampedArray; w: number; h: number } | null {
    const c = this.ensure();
    const grab = this.app.source.grabAt(c.width, c.height);
    return grab ? { data: grab.data, w: grab.width, h: grab.height } : null;
  }

  /** Merges a selection (one byte per mask pixel) into the mask in the current mode. */
  private apply(sel: Uint8Array, replace: boolean): void {
    this.checkpoint();
    const a = replace ? new Uint8Array(sel.length) : this.alpha();
    for (let i = 0; i < sel.length; i++) {
      if (replace) a[i] = this.mode === 'dither' ? sel[i] : 255 - sel[i];
      else if (this.mode === 'dither') a[i] = Math.max(a[i], sel[i]);
      else a[i] = Math.min(a[i], 255 - sel[i]);
    }
    this.setAlpha(a);
    this.app.refresh(true);
  }

  /** Magic wand at a source-image point: selects the similar-coloured region around it. */
  wand(x: number, y: number): void {
    const px = this.sourcePixels();
    if (!px) return;
    const k = px.w / this.app.source.width;
    this.apply(floodSelect(px.data, px.w, px.h, x * k, y * k, this.tolerance), false);
  }

  /** Replaces the mask with the pixels in a brightness range. */
  selectBrightness(low: number, high: number): void {
    const px = this.sourcePixels();
    if (!px) return;
    this.apply(lumaSelect(px.data, px.w, px.h, low, high), true);
  }

  /** Brush stroke in source-image coordinates. `zoom` converts the screen brush size. */
  stroke(x: number, y: number, zoom: number, start: boolean): void {
    if (this.tool === 'wand') {
      if (start) this.wand(x, y);
      return;
    }
    if (start) this.checkpoint();
    const c = this.ensure();
    const g = c.getContext('2d')!;
    const k = c.width / this.app.source.width;
    const px = x * k;
    const py = y * k;
    const r = Math.max(0.5, ((this.brush / zoom) * k) / 2);
    g.globalCompositeOperation = this.mode === 'dither' ? 'source-over' : 'destination-out';
    // stamp soft dabs along the segment; spacing scales with the brush
    const from = start || !this.last ? { x: px, y: py } : this.last;
    const dist = Math.hypot(px - from.x, py - from.y);
    const step = Math.max(0.5, r * 0.25);
    const n = Math.max(1, Math.ceil(dist / step));
    for (let i = start ? 0 : 1; i <= n; i++) this.dab(g, from.x + ((px - from.x) * i) / n, from.y + ((py - from.y) * i) / n, r);
    this.last = { x: px, y: py };
    this.bump();
  }

  private dab(g: CanvasRenderingContext2D, x: number, y: number, r: number): void {
    const inner = r * Math.min(0.999, Math.max(0, this.hardness));
    const grad = g.createRadialGradient(x, y, inner, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  endStroke(): void {
    if (this.last) this.app.refresh(true); // update undo buttons
    this.last = null;
  }

  /** Mask bytes (0..255 per pixel) at a render resolution, honouring feather and invert. */
  bytes(w: number, h: number): Uint8Array | undefined {
    if (!this.canvas) return undefined;
    const key = `${this.version}:${w}x${h}:${this.invert}:${this.feather}`;
    if (this.cache?.key === key) return this.cache.data;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.imageSmoothingEnabled = true;
    g.drawImage(this.canvas, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    const data = new Uint8Array(w * h);
    const radius = (this.feather * w) / Math.max(1, this.app.source.width);
    if (radius >= 0.5) {
      const f = new Float32Array(w * h);
      for (let i = 0; i < f.length; i++) f[i] = px[i * 4 + 3];
      boxBlur(f, w, h, 1, radius, 3);
      for (let i = 0; i < f.length; i++) data[i] = this.invert ? 255 - f[i] : f[i];
    } else for (let i = 0; i < data.length; i++) data[i] = this.invert ? 255 - px[i * 4 + 3] : px[i * 4 + 3];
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

  async load(dataUrl: string | null | undefined, opts?: { invert?: boolean; outside?: MaskOutside; feather?: number }): Promise<void> {
    if (opts?.invert !== undefined) this.invert = opts.invert;
    if (opts?.outside) this.outside = opts.outside;
    if (opts?.feather !== undefined) this.feather = opts.feather;
    this.undoStack = [];
    this.redoStack = [];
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
    c.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0);
    this.canvas = c;
    this.bump();
  }

  /** Forget the mask when the source changes shape. */
  reset(): void {
    this.canvas = null;
    this.painting = false;
    this.undoStack = [];
    this.redoStack = [];
    this.app.viewer.setPaint(null);
    this.bump();
  }
}
