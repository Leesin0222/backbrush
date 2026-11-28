import { luma } from './color';
import type { Frame } from './effects';

export interface SvgOptions {
  /** Output size multiplier (the viewBox stays in processing pixels). */
  scale: number;
  /** Omit the most common colour and leave it transparent. */
  transparentBackground: boolean;
  /** Only emit the darkest colour — for plotters, vinyl cutters and embroidery. */
  darkestOnly: boolean;
}

export interface SvgResult {
  svg: string;
  colors: number;
}

/**
 * Vectorises a dithered frame: one <path> per colour, built from horizontal runs.
 * Adjacent pixels of the same colour merge into a single rectangle segment.
 */
export function frameToSvg(f: Frame, o: SvgOptions): SvgResult {
  const { width: w, height: h, data } = f;
  const runs = new Map<number, string[]>();
  const counts = new Map<number, number>();
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      const i = (y * w + x) * 4;
      const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      let end = x + 1;
      while (end < w) {
        const j = (y * w + end) * 4;
        if (((data[j] << 16) | (data[j + 1] << 8) | data[j + 2]) !== key) break;
        end++;
      }
      let list = runs.get(key);
      if (!list) runs.set(key, (list = []));
      list.push(`M${x} ${y}h${end - x}v1h-${end - x}z`);
      counts.set(key, (counts.get(key) ?? 0) + (end - x));
      x = end;
    }
  }

  const keys = [...runs.keys()];
  const hex = (k: number) => '#' + k.toString(16).padStart(6, '0');
  const lumaOf = (k: number) => luma((k >> 16) & 255, (k >> 8) & 255, k & 255);
  let background: number | null = null;
  if (o.transparentBackground || !o.darkestOnly) {
    background = keys.reduce((a, b) => ((counts.get(b) ?? 0) > (counts.get(a) ?? 0) ? b : a), keys[0]);
  }
  let emit = keys.filter((k) => k !== background);
  if (o.darkestOnly) {
    const darkest = keys.reduce((a, b) => (lumaOf(b) < lumaOf(a) ? b : a), keys[0]);
    emit = [darkest];
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w * o.scale}" height="${h * o.scale}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges">`,
  ];
  if (!o.transparentBackground && !o.darkestOnly && background !== null) {
    parts.push(`<rect width="${w}" height="${h}" fill="${hex(background)}"/>`);
  }
  for (const k of emit) parts.push(`<path fill="${hex(k)}" d="${runs.get(k)!.join('')}"/>`);
  parts.push('</svg>');
  return { svg: parts.join('\n'), colors: keys.length };
}
