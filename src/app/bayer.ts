import { mascotUrl, type Pose } from '../brand/mascot';

/**
 * Bayer the hedgehog as an <img>. Decorative by default (empty alt); dark
 * backgrounds should use the sticker version so the outline stays visible.
 */
export function bayer(pose: Pose, o: { size: number; sticker?: boolean; className?: string; alt?: string }): HTMLImageElement {
  const img = document.createElement('img');
  img.src = mascotUrl(pose, o.sticker);
  img.alt = o.alt ?? '';
  img.width = o.size;
  img.draggable = false;
  img.className = `bayer${o.className ? ' ' + o.className : ''}`;
  img.dataset.pose = pose;
  return img;
}
