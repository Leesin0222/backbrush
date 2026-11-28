import { applyAdjustments } from './adjust';
import { dither } from './dither';
import { applyEffects, type Frame } from './effects';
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
}

/** Full pipeline: adjustments → dither → effects stack. Pure; safe to run in a worker. */
export function renderFrame(input: RenderInput): Frame {
  const { width: w, height: h, settings: s } = input;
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
  const data = dither(adjusted, w, h, q, s.dither, motion);
  const frame: Frame = { width: w, height: h, data };
  applyEffects(frame, s.effects, { time: input.time, frame: input.frame });
  return frame;
}
