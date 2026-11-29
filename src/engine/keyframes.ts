import { ALGORITHM_MAP } from './dither';
import { EFFECT_MAP } from './effects';
import type { Settings } from './settings';

export type Ease = 'linear' | 'smooth' | 'step';

export interface Keyframe {
  /** Seconds. */
  t: number;
  v: number;
  /** Interpolation used from this key to the next one. */
  ease: Ease;
}

/**
 * Keyframe tracks keyed by a settings path:
 *   adjust.<key> · dither.spread · dither.bias · dither.params.<algo>.<key> · effects.<uid>.<key>
 */
export type Tracks = Record<string, Keyframe[]>;

export const EASES: [Ease, string][] = [
  ['linear', 'Linear'],
  ['smooth', 'Ease in/out'],
  ['step', 'Hold'],
];

export function evaluate(keys: readonly Keyframe[], t: number): number {
  if (keys.length === 0) return NaN;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const span = b.t - a.t;
  let u = span > 0 ? (t - a.t) / span : 1;
  if (a.ease === 'step') u = 0;
  else if (a.ease === 'smooth') u = u * u * (3 - 2 * u);
  return a.v + (b.v - a.v) * u;
}

export function keyAt(keys: readonly Keyframe[] | undefined, t: number, eps: number): Keyframe | undefined {
  return keys?.find((k) => Math.abs(k.t - t) <= eps);
}

/** Inserts or replaces the key at time `t`, keeping keys sorted. */
export function upsertKey(keys: readonly Keyframe[] | undefined, t: number, v: number, eps: number, ease: Ease = 'smooth'): Keyframe[] {
  const out = (keys ?? []).filter((k) => Math.abs(k.t - t) > eps);
  const prev = keyAt(keys, t, eps);
  out.push({ t, v, ease: prev?.ease ?? ease });
  return out.sort((a, b) => a.t - b.t);
}

export function removeKeyAt(keys: readonly Keyframe[], t: number, eps: number): Keyframe[] {
  return keys.filter((k) => Math.abs(k.t - t) > eps);
}

/** Reads the static (un-animated) value at a path. */
export function getPath(s: Settings, path: string): number | undefined {
  const parts = path.split('.');
  switch (parts[0]) {
    case 'adjust': {
      const v = (s.adjust as unknown as Record<string, unknown>)[parts[1]];
      return typeof v === 'number' ? v : undefined;
    }
    case 'dither': {
      if (parts[1] === 'spread') return s.dither.spread;
      if (parts[1] === 'bias') return s.dither.bias;
      if (parts[1] === 'params' && parts.length === 4) {
        const v = s.dither.params[parts[2]]?.[parts[3]];
        if (typeof v === 'number') return v;
        const def = ALGORITHM_MAP.get(parts[2])?.params.find((p) => p.key === parts[3]);
        return def?.type === 'range' ? def.default : undefined;
      }
      return undefined;
    }
    case 'effects': {
      const fx = s.effects.find((e) => e.uid === parts[1]);
      if (!fx) return undefined;
      const v = fx.params[parts[2]];
      if (typeof v === 'number') return v;
      const def = EFFECT_MAP.get(fx.type)?.params.find((p) => p.key === parts[2]);
      return def?.type === 'range' ? def.default : undefined;
    }
  }
  return undefined;
}

/** Writes a value at a path (mutates). Unknown paths are ignored. */
export function setPath(s: Settings, path: string, v: number): void {
  const parts = path.split('.');
  switch (parts[0]) {
    case 'adjust':
      if (typeof (s.adjust as unknown as Record<string, unknown>)[parts[1]] === 'number')
        (s.adjust as unknown as Record<string, number>)[parts[1]] = v;
      return;
    case 'dither':
      if (parts[1] === 'spread') s.dither.spread = v;
      else if (parts[1] === 'bias') s.dither.bias = v;
      else if (parts[1] === 'params' && parts.length === 4) s.dither.params[parts[2]] = { ...(s.dither.params[parts[2]] ?? {}), [parts[3]]: v };
      return;
    case 'effects': {
      const fx = s.effects.find((e) => e.uid === parts[1]);
      if (fx) fx.params = { ...fx.params, [parts[2]]: v };
      return;
    }
  }
}

export function hasMotion(tracks: Tracks): boolean {
  return Object.values(tracks).some((keys) => keys.length > 1 && keys.some((k) => k.v !== keys[0].v));
}

/** Settings with every keyframed value replaced by its value at time `t`. */
export function applyKeyframes(s: Settings, t: number): Settings {
  const entries = Object.entries(s.keyframes ?? {}).filter(([, keys]) => keys.length > 0);
  if (entries.length === 0) return s;
  const out = structuredClone(s);
  for (const [path, keys] of entries) setPath(out, path, evaluate(keys, t));
  return out;
}

/** Drops tracks whose target no longer exists (e.g. a removed effect). */
export function pruneTracks(s: Settings): Tracks {
  const out: Tracks = {};
  for (const [path, keys] of Object.entries(s.keyframes ?? {})) if (keys.length && getPath(s, path) !== undefined) out[path] = keys;
  return out;
}

/** Human-readable label for a track path. */
export function pathLabel(s: Settings, path: string): string {
  const parts = path.split('.');
  const title = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
  if (parts[0] === 'adjust') return `Adjust › ${title(parts[1])}`;
  if (parts[0] === 'dither' && parts[1] !== 'params') return `Dither › ${title(parts[1])}`;
  if (parts[0] === 'dither') {
    const algo = ALGORITHM_MAP.get(parts[2]);
    const p = algo?.params.find((x) => x.key === parts[3]);
    return `${algo?.name ?? parts[2]} › ${p?.label ?? parts[3]}`;
  }
  if (parts[0] === 'effects') {
    const fx = s.effects.find((e) => e.uid === parts[1]);
    const def = fx ? EFFECT_MAP.get(fx.type) : undefined;
    const p = def?.params.find((x) => x.key === parts[2]);
    return `${def?.name ?? 'Effect'} › ${p?.label ?? parts[2]}`;
  }
  return path;
}

/** Slider ranges for the non-ParamDef paths (kept in sync with the sidebar). */
const FIXED_RANGES: Record<string, [number, number]> = {
  'adjust.brightness': [-1, 1],
  'adjust.contrast': [-1, 1],
  'adjust.gamma': [0.2, 3],
  'adjust.saturation': [0, 2],
  'adjust.hue': [-180, 180],
  'adjust.blackPoint': [0, 1],
  'adjust.whitePoint': [0, 1],
  'adjust.blur': [0, 20],
  'adjust.sharpen': [0, 3],
  'dither.spread': [0, 1.5],
  'dither.bias': [-1, 1],
};

/** Value range of a keyframeable path, for drawing and dragging curves. */
export function pathRange(s: Settings, path: string): [number, number] {
  const fixed = FIXED_RANGES[path];
  if (fixed) return fixed;
  const parts = path.split('.');
  const def =
    parts[0] === 'dither'
      ? ALGORITHM_MAP.get(parts[2])?.params.find((p) => p.key === parts[3])
      : parts[0] === 'effects'
        ? EFFECT_MAP.get(s.effects.find((e) => e.uid === parts[1])?.type ?? '')?.params.find((p) => p.key === parts[2])
        : undefined;
  if (def?.type === 'range') return [def.min, def.max];
  // unknown: fit the keys with some headroom
  const vals = (s.keyframes[path] ?? []).map((k) => k.v);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(1, ...vals);
  return [lo, hi];
}
