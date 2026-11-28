import { BUILTIN_PALETTES } from '../engine/palette';
import { defaultSettings, normalizeSettings, type Settings } from '../engine/settings';
import type { EffectInstance } from '../engine/effects';
import type { Params } from '../engine/params';

export interface Preset {
  id: string;
  name: string;
  builtin: boolean;
  settings: Settings;
}

const pal = (id: string) => {
  const p = BUILTIN_PALETTES.find((x) => x.id === id)!;
  return { name: p.name, colors: [...p.colors] };
};

let fxCounter = 0;
export function fx(type: string, params: Params = {}): EffectInstance {
  return { uid: `fx${Date.now().toString(36)}${(fxCounter++).toString(36)}`, type, enabled: true, params };
}

function make(name: string, edit: (s: Settings) => void): Preset {
  const s = defaultSettings();
  edit(s);
  return { id: 'builtin:' + name.toLowerCase().replace(/\W+/g, '-'), name, builtin: true, settings: normalizeSettings(s) };
}

export const BUILTIN_PRESETS: Preset[] = [
  // Retro looks use classic sRGB dithering (lighter, busier midtones);
  // photographic looks keep gamma-correct mixing so tones match the source.
  make('Classic Ink', (s) => {
    s.dither.linear = false;
  }),
  make('Newsprint', (s) => {
    s.pixelSize = 1;
    s.dither.algorithm = 'dots';
    s.dither.params.dots = { scale: 7, angle: 45 };
    s.adjust.contrast = 0.15;
    s.palette = { ...pal('ink'), distance: 'oklab' };
  }),
  make('Mac Desktop', (s) => {
    s.dither.linear = false;
    s.pixelSize = 2;
    s.dither.algorithm = 'atkinson';
    s.adjust.contrast = 0.1;
    s.palette = { ...pal('mono'), distance: 'rgb' };
  }),
  make('Handheld LCD', (s) => {
    s.dither.linear = false;
    s.pixelSize = 4;
    s.dither.algorithm = 'bayer4';
    s.palette = { ...pal('lcd'), distance: 'oklab' };
    s.effects = [fx('scanlines', { spacing: 4, thickness: 1, intensity: 0.18 })];
  }),
  make('CMYK Print', (s) => {
    s.pixelSize = 1;
    s.dither.algorithm = 'cmyk';
    s.dither.params.cmyk = { scale: 6, angle: 0, shape: 'dots', gcr: 0.8, paper: true };
    s.adjust.saturation = 1.2;
  }),
  make('Riso Zine', (s) => {
    s.pixelSize = 2;
    s.dither.algorithm = 'blue';
    s.dither.colorMode = 'ramp';
    s.palette = { ...pal('riso'), distance: 'oklab' };
    s.adjust.contrast = 0.2;
    s.effects = [fx('grain', { amount: 0.08, animate: false })];
  }),
  make('Vapor Glitch', (s) => {
    s.dither.linear = false;
    s.pixelSize = 3;
    s.dither.algorithm = 'floyd-steinberg';
    s.dither.colorMode = 'rgb';
    s.palette = { ...pal('vapor'), distance: 'oklab' };
    s.effects = [
      fx('slice', { amount: 0.18, shift: 30, height: 4, rate: 6 }),
      fx('chromatic', { amount: 2.5 }),
      fx('bloom', { threshold: 0.6, radius: 10, intensity: 0.9 }),
      fx('scanlines', { spacing: 3, intensity: 0.3 }),
    ];
  }),
  make('Amber Terminal', (s) => {
    s.dither.linear = false;
    s.pixelSize = 3;
    s.dither.algorithm = 'bayer8';
    s.palette = { ...pal('amber'), distance: 'oklab' };
    s.effects = [
      fx('bloom', { threshold: 0.45, radius: 6, intensity: 1.4, tint: '#ffb35c' }),
      fx('scanlines', { spacing: 2, intensity: 0.35 }),
      fx('crt', { curvature: 0.14, vignette: 0.6, mask: 0.15 }),
    ];
  }),
  make('Thermal Cam', (s) => {
    s.pixelSize = 4;
    s.dither.algorithm = 'sierra-lite';
    s.adjust.blur = 2;
    s.palette = { ...pal('thermal'), distance: 'oklab' };
    s.effects = [fx('grain', { amount: 0.06 })];
  }),
  make('Engraving', (s) => {
    s.pixelSize = 1;
    s.dither.algorithm = 'waves';
    s.dither.params.waves = { scale: 5, angle: 20 };
    s.adjust.contrast = 0.25;
    s.palette = { ...pal('ink'), distance: 'oklab' };
  }),
  make('Boiling Sketch', (s) => {
    s.dither.linear = false;
    s.pixelSize = 2;
    s.dither.algorithm = 'blue';
    s.palette = { ...pal('ink'), distance: 'oklab' };
    s.animation.boil = 8;
    s.animation.jitter = 0.15;
  }),
  make('Phosphor Scroll', (s) => {
    s.dither.linear = false;
    s.pixelSize = 3;
    s.dither.algorithm = 'lines';
    s.dither.params.lines = { scale: 4, angle: 0 };
    s.palette = { ...pal('phosphor'), distance: 'oklab' };
    s.animation.scrollY = 16;
    s.effects = [fx('bloom', { threshold: 0.4, radius: 8, intensity: 1.2, tint: '#8cff9a' }), fx('crt', {})];
  }),
  make('Hilbert Streaks', (s) => {
    s.dither.linear = false;
    s.pixelSize = 2;
    s.dither.algorithm = 'riemersma';
    s.dither.colorMode = 'rgb';
    s.palette = { ...pal('ega'), distance: 'redmean' };
  }),
  make('Terminal Text', (s) => {
    s.dither.linear = false;
    s.pixelSize = 1;
    s.dither.algorithm = 'ascii';
    s.dither.params.ascii = { scale: 2, charset: 'ascii', color: 'mono', invert: false, diffuse: true };
    s.adjust.contrast = 0.2;
    s.palette = { ...pal('phosphor'), distance: 'oklab' };
    s.effects = [fx('bloom', { threshold: 0.35, radius: 6, intensity: 1.1, tint: '#8cff9a' })];
  }),
  make('Breathing Halftone', (s) => {
    s.pixelSize = 1;
    s.dither.algorithm = 'dots';
    s.dither.params.dots = { scale: 6, angle: 45 };
    s.palette = { ...pal('riso'), distance: 'oklab' };
    s.animation.duration = 3;
    s.animation.fps = 15;
    s.keyframes = {
      'dither.params.dots.scale': [
        { t: 0, v: 5, ease: 'smooth' },
        { t: 1.5, v: 14, ease: 'smooth' },
        { t: 3, v: 5, ease: 'smooth' },
      ],
      'dither.params.dots.angle': [
        { t: 0, v: 45, ease: 'linear' },
        { t: 3, v: 135, ease: 'linear' },
      ],
    };
  }),
];

const USER_KEY = 'backbrush.presets.v1';

export function loadUserPresets(): Preset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(USER_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => p && typeof p.name === 'string')
      .map((p) => ({ id: String(p.id), name: p.name, builtin: false, settings: normalizeSettings(p.settings) }));
  } catch {
    return [];
  }
}

export function saveUserPresets(list: Preset[]): void {
  localStorage.setItem(USER_KEY, JSON.stringify(list.map(({ id, name, settings }) => ({ id, name, settings }))));
}

export function presetFile(name: string, settings: Settings): Blob {
  return new Blob([JSON.stringify({ app: 'backbrush', kind: 'preset', name, settings }, null, 2)], { type: 'application/json' });
}

export function parsePresetFile(text: string): { name: string; settings: Settings } {
  const raw = JSON.parse(text);
  const settings = raw && typeof raw === 'object' && 'settings' in raw ? raw.settings : raw;
  return { name: typeof raw?.name === 'string' ? raw.name : 'Imported', settings: normalizeSettings(settings) };
}
