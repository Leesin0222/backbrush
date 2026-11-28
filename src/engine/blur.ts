/**
 * In-place separable box blur on an interleaved float buffer with `ch` channels.
 * Repeating it `passes` times approximates a gaussian.
 */
export function boxBlur(buf: Float32Array, w: number, h: number, ch: number, radius: number, passes = 3): void {
  const r = Math.max(0, Math.round(radius));
  if (r === 0 || w === 0 || h === 0) return;
  const tmp = new Float32Array(Math.max(w, h) * ch);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) blurLine(buf, y * w * ch, ch, w, ch, r, tmp);
    for (let x = 0; x < w; x++) blurLine(buf, x * ch, w * ch, h, ch, r, tmp);
  }
}

function blurLine(buf: Float32Array, start: number, stride: number, len: number, ch: number, r: number, tmp: Float32Array): void {
  const inv = 1 / (2 * r + 1);
  for (let c = 0; c < ch; c++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += buf[start + clampIdx(i, len) * stride + c];
    for (let i = 0; i < len; i++) {
      tmp[i * ch + c] = acc * inv;
      acc += buf[start + clampIdx(i + r + 1, len) * stride + c] - buf[start + clampIdx(i - r, len) * stride + c];
    }
  }
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) buf[start + i * stride + c] = tmp[i * ch + c];
}

function clampIdx(i: number, len: number): number {
  return i < 0 ? 0 : i >= len ? len - 1 : i;
}
