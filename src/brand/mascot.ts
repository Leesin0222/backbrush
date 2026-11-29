/**
 * Bayer, the Backbrush hedgehog. A hedgehog's back is a brush, hence the name of the app.
 * The art is pixel-drawn in Riso pink; `-sticker` versions carry a paper border for dark backgrounds.
 */
import ball from './bayer-ball.png';
import ballSticker from './bayer-ball-sticker.png';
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

/** URL of a pose. Use the sticker version on dark backgrounds. */
export function mascotUrl(pose: Pose, sticker = false): string {
  return sticker ? ART[pose].sticker : ART[pose].plain;
}
