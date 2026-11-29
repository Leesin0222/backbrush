/// <reference lib="webworker" />
import { setGlyphRasterizer } from '../engine/ascii';
import { renderFrame, type RenderInput } from '../engine/pipeline';
import { gpuAvailable, gpuDither, gpuEligible } from './gpu';
import { gpuEffects } from './gpu-effects';

export interface WorkerRequest extends RenderInput {
  id: number;
  /** Use the WebGL2 path when it can handle the settings (previews only). */
  preferGpu?: boolean;
}

export type WorkerResponse =
  | { id: number; ok: true; width: number; height: number; data: Uint8ClampedArray; ms: number; gpu: boolean }
  | { id: number; ok: false; error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

// Text glyphs for the ASCII "custom" and "text" modes are rasterised with the platform font.
if (typeof OffscreenCanvas !== 'undefined') {
  const canvas = new OffscreenCanvas(8, 8);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (g) {
    setGlyphRasterizer((ch, size) => {
      if (canvas.width !== size) canvas.width = canvas.height = size;
      g.clearRect(0, 0, size, size);
      g.fillStyle = '#fff';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `700 ${Math.round(size * 0.92)}px ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono CJK KR", monospace`;
      g.fillText(ch, size / 2, size / 2 + size * 0.04);
      const px = g.getImageData(0, 0, size, size).data;
      const out = new Uint8Array(size * size);
      for (let i = 0; i < out.length; i++) out[i] = px[i * 4 + 3] > 110 ? 1 : 0;
      return out;
    });
  }
}

ctx.onmessage = (e: MessageEvent<WorkerRequest | { type: 'probe' }>) => {
  const msg = e.data;
  if ('type' in msg) {
    ctx.postMessage({ type: 'probe', gpu: gpuAvailable() });
    return;
  }
  const req = msg;
  const t0 = performance.now();
  try {
    let usedGpu = false;
    const accel =
      req.preferGpu && gpuEligible(req.settings.dither.algorithm)
        ? (a: Parameters<typeof gpuDither>[0]) => {
            const r = gpuDither(a);
            usedGpu = r !== null;
            return r;
          }
        : undefined;
    let fxOnGpu = false;
    const fxAccel = req.preferGpu
      ? (...args: Parameters<typeof gpuEffects>) => {
          fxOnGpu = gpuEffects(...args);
          return fxOnGpu;
        }
      : undefined;
    const out = renderFrame(req, accel, fxAccel);
    const res: WorkerResponse = { id: req.id, ok: true, width: out.width, height: out.height, data: out.data, ms: performance.now() - t0, gpu: usedGpu || fxOnGpu };
    ctx.postMessage(res, [out.data.buffer]);
  } catch (err) {
    const res: WorkerResponse = { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    ctx.postMessage(res);
  }
};
