import { blinkUrl, mascotUrl, POSE_SIZE, type Pose } from '../brand/mascot';

/**
 * Bayer the hedgehog as an <img>. Decorative by default (empty alt); dark
 * backgrounds should use the sticker version so the outline stays visible.
 */
export function bayer(pose: Pose, o: { size: number; sticker?: boolean; className?: string; alt?: string }): HTMLImageElement {
  const img = document.createElement('img');
  img.src = mascotUrl(pose, o.sticker);
  img.alt = o.alt ?? '';
  img.width = o.size;
  img.height = Math.round((o.size * POSE_SIZE[pose][1]) / POSE_SIZE[pose][0]);
  img.draggable = false;
  img.className = `bayer${o.className ? ' ' + o.className : ''}`;
  img.dataset.pose = pose;
  return img;
}

/**
 * The idle pose, alive: it breathes and blinks now and then (both stop when the
 * system asks for reduced motion).
 */
export function livelyBayer(o: { size: number; sticker?: boolean; className?: string }): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = `bayer-alive${o.className ? ' ' + o.className : ''}`;
  wrap.style.width = `${o.size}px`;
  const shut = document.createElement('img');
  shut.src = blinkUrl(o.sticker);
  shut.alt = '';
  shut.className = 'bayer-blink';
  shut.width = o.size;
  shut.height = Math.round((o.size * POSE_SIZE.idle[1]) / POSE_SIZE.idle[0]);
  shut.draggable = false;
  // a different blink rhythm per instance so several Bayers don't blink in unison
  wrap.style.setProperty('--blink-delay', `${(-Math.random() * 4).toFixed(2)}s`);
  wrap.append(bayer('idle', { size: o.size, sticker: o.sticker }), shut);
  return wrap;
}
