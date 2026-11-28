import { GIFEncoder, applyPalette, quantize, type GifEncoder } from 'gifenc';
import type { Frame } from './effects';

/**
 * Animated GIF writer.
 * - Exact palettes when a frame has ≤255 colours (always true for plain dithers).
 * - Inter-frame diffing: pixels unchanged since the previous frame are written as
 *   transparent with "do not dispose", so static regions cost almost nothing.
 * - Source transparency (alpha < 128) becomes GIF transparency; diffing is then
 *   disabled because a transparent pixel can't both mean "unchanged" and "clear".
 */
export class GifWriter {
  private gif: GifEncoder = GIFEncoder();
  private prev: Uint32Array | null = null;
  private alphaMode: boolean | null = null;
  frames = 0;

  constructor(private readonly diff = true) {}

  add(f: Frame, delayMs: number): void {
    const n = f.width * f.height;
    const px = new Uint32Array(f.data.buffer, f.data.byteOffset, n);
    if (this.alphaMode === null) this.alphaMode = px.some((c) => c >>> 24 < 128);
    const diffing = this.diff && !this.alphaMode && this.prev !== null && this.prev.length === n;

    const masked = new Uint8Array(n);
    let anyMasked = false;
    for (let i = 0; i < n; i++) {
      const c = px[i];
      if (c >>> 24 < 128 || (diffing && (c | 0xff000000) === (this.prev![i] | 0xff000000))) {
        masked[i] = 1;
        anyMasked = true;
      }
    }

    let palette: number[][] = [];
    let index: Uint8Array = new Uint8Array(n);
    const map = new Map<number, number>();
    let overflow = false;
    for (let i = 0; i < n; i++) {
      if (masked[i]) continue;
      const c = px[i] | 0xff000000;
      let k = map.get(c);
      if (k === undefined) {
        if (palette.length >= 255) {
          overflow = true;
          break;
        }
        k = palette.length;
        map.set(c, k);
        palette.push([c & 255, (c >>> 8) & 255, (c >>> 16) & 255]);
      }
      index[i] = k;
    }
    if (overflow) {
      palette = quantize(f.data, 255);
      index = applyPalette(f.data, palette);
    }
    if (palette.length === 0) palette.push([0, 0, 0]);
    let transparentIndex = 0;
    if (anyMasked) {
      transparentIndex = palette.length;
      palette.push([0, 0, 0]);
      for (let i = 0; i < n; i++) if (masked[i]) index[i] = transparentIndex;
    }

    this.gif.writeFrame(index, f.width, f.height, {
      palette,
      delay: delayMs,
      repeat: 0,
      transparent: anyMasked,
      transparentIndex,
      dispose: this.alphaMode ? 2 : 1,
    });
    this.prev = px.slice();
    this.frames++;
  }

  finish(): Uint8Array {
    this.gif.finish();
    return this.gif.bytes();
  }
}
