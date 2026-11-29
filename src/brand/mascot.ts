/**
 * Bayer, the Backbrush hedgehog. A hedgehog's back is a brush, hence the name of the app.
 * The art is pixel-drawn in Riso pink; `-sticker` versions carry a paper border for dark backgrounds.
 */
import ball from './bayer-ball.png';
import ballSticker from './bayer-ball-sticker.png';
import blink from './bayer-blink.png';
import blinkSticker from './bayer-blink-sticker.png';
import happy from './bayer-happy.png';
import happySticker from './bayer-happy-sticker.png';
import idle from './bayer-idle.png';
import idleSticker from './bayer-idle-sticker.png';
import sleep from './bayer-sleep.png';
import sleepSticker from './bayer-sleep-sticker.png';

export type Pose = 'idle' | 'happy' | 'sleep' | 'ball';

export const BRAND = {
  ink: '#0e0e10',
  paper: '#f1ede3',
  pink: '#ff4f9a',
  cream: '#fff4dc',
} as const;

const ART: Record<Pose, { plain: string; sticker: string }> = {
  idle: { plain: idle, sticker: idleSticker },
  happy: { plain: happy, sticker: happySticker },
  sleep: { plain: sleep, sticker: sleepSticker },
  ball: { plain: ball, sticker: ballSticker },
};

/** Pixel size of each pose (plain and sticker art share it), so images can reserve their height. */
export const POSE_SIZE: Record<Pose, [number, number]> = {
  idle: [552, 515],
  happy: [551, 514],
  sleep: [670, 409],
  ball: [534, 471],
};

/** The idle pose with its eye shut, laid over the idle pose to blink. */
export function blinkUrl(sticker = false): string {
  return sticker ? blinkSticker : blink;
}

/** URL of a pose. Use the sticker version on dark backgrounds. */
export function mascotUrl(pose: Pose, sticker = false): string {
  return sticker ? ART[pose].sticker : ART[pose].plain;
}
