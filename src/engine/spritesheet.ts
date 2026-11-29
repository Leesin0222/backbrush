export interface SheetLayout {
  cols: number;
  rows: number;
  width: number;
  height: number;
}

/**
 * Grid for `count` frames, row-major. Picks the column count whose sheet is
 * closest to square (aspect ratio), then the one with fewer empty cells, then
 * the wider one. Throws when no grid fits within `maxSide` on both axes.
 */
export function layoutSheet(count: number, frameW: number, frameH: number, maxSide = 8192): SheetLayout {
  if (!(count >= 1 && frameW >= 1 && frameH >= 1)) throw new Error('Sprite sheet: needs at least one frame of at least 1x1');
  let best: (SheetLayout & { ratio: number; empty: number }) | null = null;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const width = cols * frameW;
    const height = rows * frameH;
    if (width > maxSide || height > maxSide) continue;
    const ratio = Math.max(width, height) / Math.min(width, height);
    const empty = cols * rows - count;
    const better =
      !best ||
      ratio < best.ratio - 1e-9 ||
      (Math.abs(ratio - best.ratio) <= 1e-9 && (empty < best.empty || (empty === best.empty && cols > best.cols)));
    if (better) best = { cols, rows, width, height, ratio, empty };
  }
  if (!best)
    throw new Error(`Sprite sheet: ${count} frames of ${frameW}x${frameH} do not fit in ${maxSide}x${maxSide}`);
  return { cols: best.cols, rows: best.rows, width: best.width, height: best.height };
}

/**
 * TexturePacker "JSON (Array)" data for a sheet laid out by `layoutSheet`
 * (also read by Phaser, PixiJS and Aseprite-style tooling). The image is
 * `${name}.png`; every frame lasts 1000/fps ms.
 */
export function sheetJson(name: string, count: number, frameW: number, frameH: number, cols: number, fps: number): string {
  const c = Math.max(1, Math.round(cols));
  const rows = Math.ceil(count / c);
  const duration = Math.round(1000 / (fps > 0 ? fps : 1));
  const digits = String(Math.max(0, count - 1)).length;
  const frames = Array.from({ length: count }, (_, i) => ({
    filename: `${name}-${String(i).padStart(digits, '0')}.png`,
    frame: { x: (i % c) * frameW, y: Math.floor(i / c) * frameH, w: frameW, h: frameH },
    rotated: false,
    trimmed: false,
    spriteSourceSize: { x: 0, y: 0, w: frameW, h: frameH },
    sourceSize: { w: frameW, h: frameH },
    duration,
  }));
  const meta = {
    app: 'Backbrush',
    version: '1.0',
    image: `${name}.png`,
    format: 'RGBA8888',
    size: { w: c * frameW, h: rows * frameH },
    scale: '1',
    frameRate: fps,
  };
  return JSON.stringify({ frames, meta }, null, 2);
}
