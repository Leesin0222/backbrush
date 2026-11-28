import { luma } from './color';
import type { Frame } from './effects';

export interface SvgOptions {
  /** Output size multiplier (the viewBox stays in processing pixels). */
  scale: number;
  /** Omit the most common colour and leave it transparent. */
  transparentBackground: boolean;
  /** Only emit the darkest colour (for plotters, vinyl cutters and embroidery). */
  darkestOnly: boolean;
}

export interface SvgResult {
  svg: string;
  colors: number;
  rects: number;
}

interface OpenRect {
  x: number;
  y: number;
  w: number;
  h: number;
  color: number;
}

/**
 * Vectorises a dithered frame into one <path> per colour. Horizontal runs of a
 * colour are merged, then identical runs on consecutive rows grow into taller
 * rectangles, which shrinks flat areas dramatically. Transparent pixels are skipped.
 */
export function frameToSvg(f: Frame, o: SvgOptions): SvgResult {
  const { width: w, height: h, data } = f;
  const paths = new Map<number, { parts: string[]; x: number; y: number }>();
  const counts = new Map<number, number>();
  let rects = 0;
  let hasAlpha = false;
  // Each rect is a closed subpath; after `z` the pen returns to the subpath start, so the
  // next rect can use a short relative move (`m dx dy`) instead of absolute coordinates.
  const emit = (r: OpenRect) => {
    let p = paths.get(r.color);
    if (!p) paths.set(r.color, (p = { parts: [], x: 0, y: 0 }));
    const move = p.parts.length ? `m${r.x - p.x} ${r.y - p.y}` : `M${r.x} ${r.y}`;
    p.parts.push(`${move}h${r.w}v${r.h}h-${r.w}z`);
    p.x = r.x;
    p.y = r.y;
    rects++;
  };

  let open = new Map<string, OpenRect>();
  for (let y = 0; y < h; y++) {
    const next = new Map<string, OpenRect>();
    let x = 0;
    while (x < w) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 128) {
        hasAlpha = true;
        x++;
        continue;
      }
      const color = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      let end = x + 1;
      while (end < w) {
        const j = (y * w + end) * 4;
        if (data[j + 3] < 128 || ((data[j] << 16) | (data[j + 1] << 8) | data[j + 2]) !== color) break;
        end++;
      }
      const key = `${x},${end - x},${color}`;
      const prev = open.get(key);
      if (prev) {
        prev.h++;
        open.delete(key);
        next.set(key, prev);
      } else next.set(key, { x, y, w: end - x, h: 1, color });
      counts.set(color, (counts.get(color) ?? 0) + (end - x));
      x = end;
    }
    for (const r of open.values()) emit(r);
    open = next;
  }
  for (const r of open.values()) emit(r);

  const keys = [...paths.keys()];
  const hex = (k: number) => '#' + k.toString(16).padStart(6, '0');
  const lumaOf = (k: number) => luma((k >> 16) & 255, (k >> 8) & 255, k & 255);
  const dominant = keys.reduce((a, b) => ((counts.get(b) ?? 0) > (counts.get(a) ?? 0) ? b : a), keys[0]);

  let emitKeys = keys;
  let background: number | null = null;
  if (o.darkestOnly) {
    emitKeys = keys.length ? [keys.reduce((a, b) => (lumaOf(b) < lumaOf(a) ? b : a), keys[0])] : [];
  } else if (keys.length && o.transparentBackground) {
    // the dominant colour is treated as background and dropped
    emitKeys = keys.filter((k) => k !== dominant);
  } else if (keys.length && !hasAlpha) {
    // the dominant colour becomes one background rect; with source alpha every colour stays a path
    emitKeys = keys.filter((k) => k !== dominant);
    background = dominant;
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w * o.scale}" height="${h * o.scale}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges">`,
  ];
  if (background !== null) parts.push(`<rect width="${w}" height="${h}" fill="${hex(background)}"/>`);
  for (const k of emitKeys) parts.push(`<path fill="${hex(k)}" d="${paths.get(k)!.parts.join('')}"/>`);
  parts.push('</svg>');
  return { svg: parts.join('\n'), colors: keys.length, rects };
}
