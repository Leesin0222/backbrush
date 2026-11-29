import { applyAdjustments } from './adjust';
import { dither, type Motion } from './dither';
import { applyEffects, type EffectContext, type EffectInstance, type Frame } from './effects';
import { upscale } from './frame';
import { applyKeyframes } from './keyframes';
import { getQuantizer, type Quantizer } from './palette';
import { motionAt, type Settings } from './settings';

export interface RenderInput {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  settings: Settings;
  time: number;
  frame: number;
  /**
   * How much coarser than normal this render is (draft previews use 2–4).
   * Spatial parameters are divided by it so patterns keep their on-screen size.
   */
  resScale?: number;
  /**
   * Integer factor back to source resolution. When `settings.effectsHiRes` is on,
   * the dithered frame is upscaled by this before effects run.
   */
  effectScale?: number;
  /**
   * Optional region mask at processing resolution (0..255, one byte per pixel).
   * 255 keeps the dither, 0 shows `maskOutside`, values between blend (feathered edges).
   */
  mask?: Uint8Array;
  maskOutside?: 'original' | 'transparent';
}

/** Optional accelerated adjust+dither stage (the WebGL path). Returns null to fall back to the CPU. */
export type DitherAccel = (a: {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  settings: Settings;
  motion: Motion;
  quantizer: Quantizer;
}) => Uint8ClampedArray | null;

/** Optional accelerated effects stage; returns false to fall back to the CPU. */
export type EffectsAccel = (frame: Frame, effects: EffectInstance[], ctx: EffectContext) => boolean;

/** Full pipeline: keyframes → adjustments → dither → (upscale) → effects → alpha. Pure; safe in a worker. */
export function renderFrame(input: RenderInput, accel?: DitherAccel, fxAccel?: EffectsAccel): Frame {
  const { width: w, height: h } = input;
  const s = applyKeyframes(input.settings, input.time);
  const f = Math.max(1, input.resScale ?? 1);
  const adjust = f === 1 ? s.adjust : { ...s.adjust, blur: s.adjust.blur / f };
  const distance = s.dither.linear && s.dither.colorMode === 'rgb' ? 'linear' : s.palette.distance;
  const q = getQuantizer(s.palette.colors, distance);
  const motion = motionAt(s.animation, input.time);
  if (f !== 1) {
    motion.scaleMul /= f;
    motion.offX /= f;
    motion.offY /= f;
  }
  let data = accel?.({ data: input.data, width: w, height: h, settings: s, motion, quantizer: q }) ?? null;
  if (!data) data = dither(applyAdjustments(input.data, w, h, adjust), w, h, q, s.dither, motion);
  let frame: Frame = { width: w, height: h, data };
  if (input.mask && input.mask.length === w * h) applyMask(frame, input.data, input.mask, input.maskOutside ?? 'original');

  const k = s.effectsHiRes ? Math.max(1, Math.round(input.effectScale ?? 1)) : 1;
  if (k > 1 && s.effects.some((e) => e.enabled)) frame = upscale(frame, k);
  // draft frames are f× coarser: shrink pixel-valued effect params to keep their on-screen size
  const ctx: EffectContext = { time: input.time, frame: input.frame, unit: 1 / f };
  if (!fxAccel?.(frame, s.effects, ctx)) applyEffects(frame, s.effects, ctx);

  if (s.transparency) applyAlpha(frame, input.data, w, h);
  return frame;
}

/**
 * Outside the mask, show the untouched source (or nothing). Soft mask values blend
 * the dither with the original, so feathered edges fade instead of stepping.
 */
function applyMask(frame: Frame, src: Uint8ClampedArray, mask: Uint8Array, outside: 'original' | 'transparent'): void {
  const d = frame.data;
  for (let i = 0; i < mask.length; i++) {
    const m = mask[i];
    if (m === 255) continue;
    const j = i * 4;
    if (outside === 'transparent') {
      d[j + 3] = (d[j + 3] * m) / 255;
    } else if (m === 0) {
      d[j] = src[j];
      d[j + 1] = src[j + 1];
      d[j + 2] = src[j + 2];
    } else {
      const a = m / 255;
      d[j] = d[j] * a + src[j] * (1 - a);
      d[j + 1] = d[j + 1] * a + src[j + 1] * (1 - a);
      d[j + 2] = d[j + 2] * a + src[j + 2] * (1 - a);
    }
  }
}

/** 1-bit alpha from the source, sampled at the (possibly upscaled) frame resolution. */
function applyAlpha(frame: Frame, src: Uint8ClampedArray, w: number, h: number): void {
  const k = frame.width / w;
  for (let y = 0; y < frame.height; y++) {
    const sy = Math.min(h - 1, (y / k) | 0);
    for (let x = 0; x < frame.width; x++) {
      const a = src[(sy * w + Math.min(w - 1, (x / k) | 0)) * 4 + 3];
      frame.data[(y * frame.width + x) * 4 + 3] = a >= 128 ? 255 : 0;
    }
  }
}
