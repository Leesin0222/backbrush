import { applyAdjustments } from './adjust';
import { dither } from './dither';
import { applyEffects, type Frame } from './effects';
import { upscale } from './frame';
import { applyKeyframes } from './keyframes';
import { getQuantizer } from './palette';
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
}

/** Full pipeline: keyframes → adjustments → dither → (upscale) → effects → alpha. Pure; safe in a worker. */
export function renderFrame(input: RenderInput): Frame {
  const { width: w, height: h } = input;
  const s = applyKeyframes(input.settings, input.time);
  const f = Math.max(1, input.resScale ?? 1);
  const adjust = f === 1 ? s.adjust : { ...s.adjust, blur: s.adjust.blur / f };
  const adjusted = applyAdjustments(input.data, w, h, adjust);
  const distance = s.dither.linear && s.dither.colorMode === 'rgb' ? 'linear' : s.palette.distance;
  const q = getQuantizer(s.palette.colors, distance);
  const motion = motionAt(s.animation, input.time);
  if (f !== 1) {
    motion.scaleMul /= f;
    motion.offX /= f;
    motion.offY /= f;
  }
  let frame: Frame = { width: w, height: h, data: dither(adjusted, w, h, q, s.dither, motion) };

  const k = s.effectsHiRes ? Math.max(1, Math.round(input.effectScale ?? 1)) : 1;
  if (k > 1 && s.effects.some((e) => e.enabled)) frame = upscale(frame, k);
  applyEffects(frame, s.effects, { time: input.time, frame: input.frame });

  if (s.transparency) applyAlpha(frame, input.data, w, h);
  return frame;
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
