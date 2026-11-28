/// <reference lib="webworker" />
import { renderFrame } from '../engine/pipeline';
import type { Settings } from '../engine/settings';

export interface WorkerRequest {
  id: number;
  width: number;
  height: number;
  data: Uint8ClampedArray;
  settings: Settings;
  time: number;
  frame: number;
  resScale?: number;
  effectScale?: number;
}

export type WorkerResponse =
  | { id: number; ok: true; width: number; height: number; data: Uint8ClampedArray; ms: number }
  | { id: number; ok: false; error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  const t0 = performance.now();
  try {
    const out = renderFrame(req);
    const res: WorkerResponse = { id: req.id, ok: true, width: out.width, height: out.height, data: out.data, ms: performance.now() - t0 };
    ctx.postMessage(res, [out.data.buffer]);
  } catch (err) {
    const res: WorkerResponse = { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    ctx.postMessage(res);
  }
};
