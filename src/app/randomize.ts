import { ALGORITHMS } from '../engine/dither';
import { BUILTIN_PALETTES } from '../engine/palette';
import type { Settings } from '../engine/settings';
import { fx } from './presets';

const pick = <T,>(a: readonly T[]): T => a[Math.floor(Math.random() * a.length)];

/** A random-but-tasteful look: keeps adjustments, swaps algorithm, palette and maybe one effect. */
export function randomSettings(base: Settings): Settings {
  const s: Settings = structuredClone(base);
  const algo = pick(ALGORITHMS.filter((a) => a.id !== 'threshold' && a.id !== 'cmyk'));
  s.dither.algorithm = algo.id;
  const pal = pick(BUILTIN_PALETTES);
  s.palette = { name: pal.name, colors: [...pal.colors], distance: 'oklab' };
  s.dither.colorMode = pal.colors.length > 6 && Math.random() < 0.7 ? 'rgb' : 'ramp';
  s.dither.spread = 1;
  s.dither.bias = 0;
  s.pixelSize = pick([1, 2, 2, 3, 4]);
  if (algo.category === 'pattern') {
    s.dither.params[algo.id] = { ...(s.dither.params[algo.id] ?? {}), scale: pick([4, 5, 6, 8, 10]), angle: pick([0, 15, 30, 45]) };
  }
  const extras = ['bloom', 'chromatic', 'scanlines', 'crt', 'grain', 'slice', 'blocks'];
  s.effects = Math.random() < 0.5 ? [fx(pick(extras))] : [];
  return s;
}
