import { DEFAULT_ADJUST, type Adjust } from './adjust';
import type { DitherSettings, Motion } from './dither';
import type { EffectInstance } from './effects';
import { hasMotion, type Keyframe, type Tracks } from './keyframes';
import type { DistanceMode } from './palette';

export interface AnimationSettings {
  fps: number;
  /** Loop length for still images, seconds. */
  duration: number;
  /** Noise reseeds per second ("boil"). 0 = static. */
  boil: number;
  /** Extra per-pixel noise before quantisation, 0..1. */
  jitter: number;
  scrollX: number; // px/s in processing pixels
  scrollY: number;
  rotate: number; // deg/s, pattern dithers
  pulse: number; // tonal bias amplitude
  pulseSpeed: number; // Hz
  zoomPulse: number; // pattern scale amplitude 0..1
}

export interface PaletteSettings {
  name: string;
  colors: string[];
  distance: DistanceMode;
}

export interface Settings {
  version: 1;
  /** Downscale factor: each output "pixel" covers this many source pixels. */
  pixelSize: number;
  adjust: Adjust;
  dither: DitherSettings;
  palette: PaletteSettings;
  effects: EffectInstance[];
  animation: AnimationSettings;
  /** Keyframed parameter tracks (see keyframes.ts). */
  keyframes: Tracks;
  /** Keep the source's transparency (1-bit alpha) instead of compositing over white. */
  transparency: boolean;
  /** Apply effects after upscaling back to source resolution, so scanlines/CRT stay fine. */
  effectsHiRes: boolean;
}

export const DEFAULT_ANIMATION: AnimationSettings = {
  fps: 12,
  duration: 2,
  boil: 0,
  jitter: 0,
  scrollX: 0,
  scrollY: 0,
  rotate: 0,
  pulse: 0,
  pulseSpeed: 0.5,
  zoomPulse: 0,
};

export function defaultSettings(): Settings {
  return {
    version: 1,
    pixelSize: 2,
    adjust: { ...DEFAULT_ADJUST },
    dither: { algorithm: 'floyd-steinberg', colorMode: 'ramp', spread: 1, bias: 0, serpentine: true, linear: true, params: {} },
    palette: { name: 'Paper & Ink', colors: ['#1b1a1f', '#f1ece0'], distance: 'oklab' },
    effects: [],
    animation: { ...DEFAULT_ANIMATION },
    keyframes: {},
    transparency: false,
    effectsHiRes: false,
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function mergeShallow<T extends object>(base: T, raw: unknown): T {
  if (!isObj(raw)) return base;
  const out = { ...base } as Record<string, unknown>;
  for (const k of Object.keys(base)) {
    const v = raw[k];
    const b = (base as Record<string, unknown>)[k];
    // only primitives are merged here; nested objects/arrays are validated by the caller
    if (typeof b !== 'object' && typeof v === typeof b && (typeof v !== 'number' || Number.isFinite(v))) out[k] = v;
  }
  return out as T;
}

/** Validates and fills in a settings object loaded from JSON (presets, files, storage). */
export function normalizeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  if (!isObj(raw)) return d;
  const s = mergeShallow(d, raw);
  s.adjust = mergeShallow(d.adjust, raw.adjust);
  s.dither = mergeShallow(d.dither, raw.dither);
  s.dither.params = isObj((raw.dither as Record<string, unknown> | undefined)?.params)
    ? structuredClone((raw.dither as { params: DitherSettings['params'] }).params)
    : {};
  s.palette = mergeShallow(d.palette, raw.palette);
  const colors = (raw.palette as Record<string, unknown> | undefined)?.colors;
  if (Array.isArray(colors) && colors.every((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) && colors.length > 0)
    s.palette.colors = colors.slice(0, 256);
  s.animation = mergeShallow(d.animation, raw.animation);
  s.effects = Array.isArray(raw.effects)
    ? raw.effects.filter(isObj).map((e, i) => ({
        uid: typeof e.uid === 'string' ? e.uid : `fx${Date.now().toString(36)}${i}`,
        type: String(e.type),
        enabled: e.enabled !== false,
        params: isObj(e.params) ? (structuredClone(e.params) as EffectInstance['params']) : {},
      }))
    : [];
  s.keyframes = normalizeTracks(raw.keyframes);
  s.version = 1;
  s.pixelSize = Math.max(1, Math.min(32, Math.round(s.pixelSize)));
  return s;
}

const EASE_SET = new Set(['linear', 'smooth', 'step']);

function normalizeTracks(raw: unknown): Tracks {
  if (!isObj(raw)) return {};
  const out: Tracks = {};
  for (const [path, keys] of Object.entries(raw)) {
    if (!Array.isArray(keys) || !/^(adjust|dither|effects)\./.test(path)) continue;
    const valid = keys
      .filter((k): k is Keyframe => isObj(k) && Number.isFinite(k.t) && Number.isFinite(k.v))
      .map((k) => ({ t: Math.max(0, k.t), v: k.v, ease: EASE_SET.has(k.ease) ? k.ease : 'smooth' }) as Keyframe)
      .sort((a, b) => a.t - b.t);
    if (valid.length) out[path] = valid;
  }
  return out;
}

/** Converts animation settings into the per-frame motion inputs for the ditherer. */
export function motionAt(a: AnimationSettings, time: number): Motion {
  return {
    seed: a.boil > 0 ? Math.floor(time * a.boil) + 1 : 0,
    jitter: a.jitter,
    offX: a.scrollX * time,
    offY: a.scrollY * time,
    angle: a.rotate * time,
    biasOffset: a.pulse * Math.sin(time * a.pulseSpeed * Math.PI * 2),
    scaleMul: 1 + a.zoomPulse * Math.sin(time * a.pulseSpeed * Math.PI * 2),
  };
}

/** True when the settings produce different output over time. */
export function isAnimated(s: Settings): boolean {
  const a = s.animation;
  if (a.boil > 0 || a.scrollX || a.scrollY || a.rotate || a.pulse || a.zoomPulse) return true;
  if (hasMotion(s.keyframes)) return true;
  return s.effects.some(
    (e) =>
      e.enabled &&
      ((['slice', 'blocks', 'shake'].includes(e.type) && e.params.rate !== 0) ||
        (e.type === 'grain' && e.params.animate !== false) ||
        (e.type === 'wave' && e.params.speed !== 0) ||
        (e.type === 'scanlines' && !!e.params.speed)),
  );
}
