import type { Frame } from '../engine/effects';
import { t } from './i18n';
import type { MaskController } from './mask';

/**
 * Zoomable, pannable canvas that shows the dithered output scaled with
 * nearest-neighbour, and optionally the original behind a split slider.
 */
export class Viewer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private out = document.createElement('canvas');
  private outCtx = this.out.getContext('2d')!;
  private original: CanvasImageSource | null = null;
  /** Logical image size (source pixels). */
  private iw = 0;
  private ih = 0;
  zoom = 1;
  private ox = 0;
  private oy = 0;
  private fitted = true;
  compare = false;
  split = 0.5;
  onZoom: (z: number) => void = () => {};
  private paint: MaskController | null = null;
  /** Last pointer position (CSS px) for the brush cursor. */
  private hover: { x: number; y: number } | null = null;
  private raf = 0;

  constructor(host: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'viewer-canvas';
    host.append(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(host);
    this.bindInput();
  }

  /** Enables mask painting with the given controller (null to stop). */
  setPaint(mask: MaskController | null): void {
    this.paint = mask;
    this.canvas.classList.toggle('painting', !!mask);
    this.requestDraw();
  }

  /** Screen (CSS px, relative to the canvas) → source image coordinates. */
  toImage(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.ox) / this.zoom, y: (sy - this.oy) / this.zoom };
  }

  hasOutput(): boolean {
    return this.out.width > 0 && this.iw > 0;
  }

  setImageSize(w: number, h: number): void {
    const changed = w !== this.iw || h !== this.ih;
    this.iw = w;
    this.ih = h;
    if (changed && this.fitted) this.fit();
  }

  setOriginal(src: CanvasImageSource | null): void {
    this.original = src;
  }

  /** Labels for the two sides of the compare split (null: original vs dithered). */
  compareLabels: [string, string] | null = null;

  /** `draft` frames are lower resolution; they must not re-trigger fit/zoom snapping. */
  setOutput(f: Frame, draft = false): void {
    if (this.out.width !== f.width || this.out.height !== f.height) {
      this.out.width = f.width;
      this.out.height = f.height;
      if (this.fitted && !draft) this.fit();
    }
    this.outCtx.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), 0, 0);
    this.requestDraw();
  }

  /** Normalised image coordinate under the centre of the viewport. */
  viewCenter(): { u: number; v: number } {
    const { width: cw, height: ch } = this.cssSize();
    if (!this.iw || !this.zoom) return { u: 0.5, v: 0.5 };
    const u = (cw / 2 - this.ox) / (this.iw * this.zoom);
    const v = (ch / 2 - this.oy) / (this.ih * this.zoom);
    return { u: Math.min(1, Math.max(0, u)), v: Math.min(1, Math.max(0, v)) };
  }

  fit(): void {
    const { width: cw, height: ch } = this.cssSize();
    if (!this.iw || !cw) return;
    let z = Math.min((cw - 48) / this.iw, (ch - 48) / this.ih);
    // snap so each dithered pixel covers a whole number of device pixels (no moiré)
    const dpr = window.devicePixelRatio || 1;
    const ratio = this.out.width ? this.iw / this.out.width : 1;
    const devPerPx = z * ratio * dpr;
    if (devPerPx >= 1) {
      const snapped = Math.floor(devPerPx) / (ratio * dpr);
      // don't shrink the preview too much just to get whole pixels
      if (snapped >= z * 0.75) z = snapped;
    }
    this.zoom = Math.max(0.02, z);
    this.ox = (cw - this.iw * this.zoom) / 2;
    this.oy = (ch - this.ih * this.zoom) / 2;
    this.fitted = true;
    this.onZoom(this.zoom);
    this.requestDraw();
  }

  setZoom(z: number, cx?: number, cy?: number): void {
    const { width: cw, height: ch } = this.cssSize();
    const px = cx ?? cw / 2;
    const py = cy ?? ch / 2;
    const nz = Math.min(64, Math.max(0.02, z));
    this.ox = px - ((px - this.ox) * nz) / this.zoom;
    this.oy = py - ((py - this.oy) * nz) / this.zoom;
    this.zoom = nz;
    this.fitted = false;
    this.onZoom(this.zoom);
    this.requestDraw();
  }

  requestDraw(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  private hatch: { canvas: HTMLCanvasElement; pattern: CanvasPattern } | null = null;

  /**
   * Diagonal ink and paper stripes over the masked area, in screen space. Two
   * contrasting stripes stay visible on any image, whatever its colours.
   */
  private drawHatch(coverage: HTMLCanvasElement, x: number, y: number, w: number, h: number): void {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    if (!this.hatch) {
      const tile = document.createElement('canvas');
      const n = Math.round(12 * dpr);
      tile.width = tile.height = n;
      const tg = tile.getContext('2d')!;
      tg.lineWidth = n / 4;
      for (const [color, shift] of [['rgba(241,237,227,0.7)', 0], ['rgba(14,14,16,0.7)', n / 2]] as const) {
        tg.strokeStyle = color;
        tg.beginPath();
        for (const o of [-n, 0, n]) {
          tg.moveTo(o + shift, n);
          tg.lineTo(o + shift + n, 0);
        }
        tg.stroke();
      }
      this.hatch = { canvas: document.createElement('canvas'), pattern: ctx.createPattern(tile, 'repeat')! };
    }
    const buf = this.hatch.canvas;
    if (buf.width !== this.canvas.width || buf.height !== this.canvas.height) {
      buf.width = this.canvas.width;
      buf.height = this.canvas.height;
    }
    const g = buf.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, buf.width, buf.height);
    g.fillStyle = this.hatch.pattern;
    g.fillRect(0, 0, buf.width, buf.height);
    g.globalCompositeOperation = 'destination-in';
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingEnabled = true;
    g.drawImage(coverage, x, y, w, h);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(buf, 0, 0);
    ctx.restore();
  }

  private checkerPattern: CanvasPattern | null = null;
  private checker(): CanvasPattern {
    if (!this.checkerPattern) {
      const c = document.createElement('canvas');
      c.width = c.height = 16;
      const g = c.getContext('2d')!;
      g.fillStyle = '#2a2a30';
      g.fillRect(0, 0, 16, 16);
      g.fillStyle = '#1e1e23';
      g.fillRect(0, 0, 8, 8);
      g.fillRect(8, 8, 8, 8);
      this.checkerPattern = this.ctx.createPattern(c, 'repeat')!;
    }
    return this.checkerPattern;
  }

  private cssSize(): { width: number; height: number } {
    return { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
  }

  private resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = this.cssSize();
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    if (this.fitted) this.fit();
    else this.requestDraw();
  }

  private draw(): void {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.hasOutput()) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = this.iw * this.zoom;
    const h = this.ih * this.zoom;
    // snap to device pixels so nearest-neighbour scaling stays crisp
    const x = Math.round(this.ox * dpr) / dpr;
    const y = Math.round(this.oy * dpr) / dpr;

    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x + 6, y + 8, w, h);
    // checkerboard shows through wherever the output is transparent
    ctx.fillStyle = this.checker();
    ctx.fillRect(x, y, w, h);
    // below 1 device pixel per dithered pixel, nearest-neighbour aliases into moiré
    const devPerPx = (w / this.out.width) * dpr;
    ctx.imageSmoothingEnabled = devPerPx < 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.out, x, y, w, h);

    if (this.compare && this.original) {
      const sx = x + w * this.split;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, sx - x, h);
      ctx.clip();
      // another dithered look stays crisp like the output; a photo is smoothed
      const ow = this.original instanceof HTMLCanvasElement ? this.original.width : 0;
      ctx.imageSmoothingEnabled = !this.compareLabels || !ow || (w / ow) * dpr < 1;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.original, x, y, w, h);
      ctx.restore();
      ctx.fillStyle = '#fff';
      ctx.fillRect(Math.round(sx) - 1, y, 2, h);
      ctx.beginPath();
      ctx.arc(sx, y + h / 2, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.font = '600 11px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⇆', sx, y + h / 2 + 1);
      ctx.textBaseline = 'alphabetic';
      const [left, right] = this.compareLabels ?? [t('ORIGINAL'), t('DITHERED')];
      const lw = ctx.measureText(left).width + 18;
      const rw = ctx.measureText(right).width + 18;
      ctx.fillStyle = 'rgba(0,0,0,.6)';
      ctx.fillRect(x + 8, y + 8, lw, 20);
      ctx.fillRect(x + w - 8 - rw, y + 8, rw, 20);
      ctx.fillStyle = '#fff';
      ctx.fillText(left, x + 8 + lw / 2, y + 22);
      ctx.fillText(right, x + w - 8 - rw / 2, y + 22);
    }

    if (this.paint) {
      const ov = this.paint.overlayCanvas();
      if (ov) this.drawHatch(ov, x, y, w, h);
      if (this.hover) {
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(this.hover.x, this.hover.y, this.paint.brush / 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.beginPath();
        ctx.arc(this.hover.x, this.hover.y, this.paint.brush / 2 + 1.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  private bindInput(): void {
    const c = this.canvas;
    c.tabIndex = 0;
    c.setAttribute('role', 'img');
    c.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (!d || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      const step = e.shiftKey ? 160 : 40;
      this.ox += d[0] * step;
      this.oy += d[1] * step;
      this.fitted = false;
      this.requestDraw();
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = c.getBoundingClientRect();
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
        this.setZoom(this.zoom * factor, e.clientX - r.left, e.clientY - r.top);
      },
      { passive: false },
    );
    type Drag = { x: number; y: number; ox: number; oy: number; mode: 'pan' | 'split' | 'paint' };
    let drag: Drag | null = null;
    // active touch/pen/mouse pointers, for two-finger pinch-zoom and pan
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { dist: number; zoom: number; cx: number; cy: number; ox: number; oy: number } | null = null;
    const local = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const pinchState = () => {
      const [a, b] = [...pointers.values()];
      return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    };

    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 2) {
        // second finger: switch to pinch, cancelling any stroke/drag
        if (drag?.mode === 'paint') this.paint?.endStroke();
        drag = null;
        const p = pinchState();
        pinch = { ...p, zoom: this.zoom, ox: this.ox, oy: this.oy };
        return;
      }
      if (pointers.size > 2) return;
      const pos = local(e);
      if (this.paint && e.button === 0 && !e.altKey) {
        drag = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy, mode: 'paint' };
        const ip = this.toImage(pos.x, pos.y);
        this.paint.stroke(ip.x, ip.y, this.zoom, true);
        return;
      }
      const splitting = this.compare && e.button === 0 && !e.altKey && !e.shiftKey;
      drag = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy, mode: splitting ? 'split' : 'pan' };
      if (splitting) this.moveSplit(e);
      c.classList.add('dragging');
    });
    c.addEventListener('pointermove', (e) => {
      const pos = local(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pos);
      if (this.paint && e.pointerType === 'mouse') {
        this.hover = pos;
        this.requestDraw();
      }
      if (pinch && pointers.size === 2) {
        const p = pinchState();
        const nz = Math.min(64, Math.max(0.02, (pinch.zoom * p.dist) / pinch.dist));
        // keep the image point under the original midpoint under the current midpoint
        this.ox = p.cx - ((pinch.cx - pinch.ox) * nz) / pinch.zoom;
        this.oy = p.cy - ((pinch.cy - pinch.oy) * nz) / pinch.zoom;
        this.zoom = nz;
        this.fitted = false;
        this.onZoom(this.zoom);
        this.requestDraw();
        return;
      }
      if (!drag) return;
      if (drag.mode === 'paint') {
        const ip = this.toImage(pos.x, pos.y);
        this.paint?.stroke(ip.x, ip.y, this.zoom, false);
        return;
      }
      if (drag.mode === 'split') return this.moveSplit(e);
      this.ox = drag.ox + e.clientX - drag.x;
      this.oy = drag.oy + e.clientY - drag.y;
      this.fitted = false;
      this.requestDraw();
    });
    const end = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (drag?.mode === 'paint') this.paint?.endStroke();
      drag = null;
      c.classList.remove('dragging');
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => {
      this.hover = null;
      if (this.paint) this.requestDraw();
    });
    c.addEventListener('dblclick', () => this.fit());
  }

  private moveSplit(e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect();
    const w = this.iw * this.zoom;
    this.split = Math.min(1, Math.max(0, (e.clientX - r.left - this.ox) / w));
    this.requestDraw();
  }
}
