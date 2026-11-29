import type { Frame } from '../engine/effects';
import type { RenderInput } from '../engine/pipeline';
import type { WorkerRequest, WorkerResponse } from '../worker/render.worker';

export type RenderJob = RenderInput & { preferGpu?: boolean };

export interface RenderResult extends Frame {
  ms: number;
  gpu: boolean;
}

interface Pending {
  req: WorkerRequest;
  preview: boolean;
  /** Must run on worker 0, the one with the WebGL context. */
  pinned: boolean;
  resolve: (r: RenderResult | null) => void;
  reject: (e: Error) => void;
}

interface Slot {
  worker: Worker;
  inflight: Pending | null;
}

function spawn(): Worker {
  return new Worker(new URL('../worker/render.worker.ts', import.meta.url), { type: 'module' });
}

/**
 * A small pool of render workers.
 * - Previews always run on worker 0 (which owns the WebGL context) and coalesce:
 *   only the newest queued preview survives, so dragging never builds a backlog.
 * - Export renders fan out across every idle worker, so animations and batches
 *   render several frames in parallel. Extra workers are created on first use.
 */
export class Renderer {
  private slots: Slot[] = [];
  private queue: Pending[] = [];
  private nextId = 1;
  private readonly size: number;
  /** Resolves once worker 0 has reported whether WebGL2 is available. */
  readonly gpuReady: Promise<boolean>;

  constructor(size = Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 1))) {
    this.size = size;
    const first = this.addSlot();
    this.gpuReady = new Promise((resolve) => {
      const onProbe = (e: MessageEvent) => {
        if (e.data?.type !== 'probe') return;
        first.worker.removeEventListener('message', onProbe);
        resolve(!!e.data.gpu);
      };
      first.worker.addEventListener('message', onProbe);
      first.worker.postMessage({ type: 'probe' });
    });
  }

  get parallelism(): number {
    return this.size;
  }

  private addSlot(): Slot {
    const slot: Slot = { worker: spawn(), inflight: null };
    slot.worker.addEventListener('message', (e: MessageEvent<WorkerResponse | { type: 'probe' }>) => {
      if ('type' in e.data) return;
      this.onResult(slot, e.data);
    });
    slot.worker.onerror = (e) => {
      const job = slot.inflight;
      slot.inflight = null;
      job?.reject(new Error(e.message || 'Render worker crashed'));
      this.pump();
    };
    this.slots.push(slot);
    return slot;
  }

  /** Resolves with null if a newer preview replaced this one before it started. */
  preview(job: RenderJob): Promise<RenderResult | null> {
    for (const p of this.queue.filter((q) => q.preview)) p.resolve(null);
    this.queue = this.queue.filter((q) => !q.preview);
    return this.enqueue(job, true);
  }

  async render(job: RenderJob): Promise<RenderResult> {
    // grow the pool lazily the first time real export work arrives
    while (this.slots.length < this.size) this.addSlot();
    const r = await this.enqueue({ ...job, preferGpu: false }, false);
    if (!r) throw new Error('Render cancelled');
    return r;
  }

  /**
   * Export render on the GPU (worker 0). The result says whether the GPU was actually
   * used; settings the GPU can't do come back from the CPU path on that worker.
   */
  async renderGpu(job: RenderJob): Promise<RenderResult> {
    const r = await this.enqueue({ ...job, preferGpu: true }, false, true);
    if (!r) throw new Error('Render cancelled');
    return r;
  }

  private enqueue(job: RenderJob, preview: boolean, pinned = preview): Promise<RenderResult | null> {
    return new Promise((resolve, reject) => {
      // copy so cached source frames are never detached by the transfer
      const data = job.data.slice();
      const mask = job.mask?.slice();
      const req: WorkerRequest = { ...job, id: this.nextId++, data, mask, settings: JSON.parse(JSON.stringify(job.settings)) };
      this.queue.push({ req, preview, pinned, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    for (let i = 0; i < this.slots.length && this.queue.length; i++) {
      const slot = this.slots[i];
      if (slot.inflight) continue;
      // previews and GPU exports are pinned to worker 0; other exports use any idle worker
      const idx = this.queue.findIndex((q) => (q.pinned ? i === 0 : true));
      if (idx < 0) continue;
      const [next] = this.queue.splice(idx, 1);
      slot.inflight = next;
      const transfer: Transferable[] = [next.req.data.buffer];
      if (next.req.mask) transfer.push(next.req.mask.buffer);
      slot.worker.postMessage(next.req, transfer);
    }
  }

  private onResult(slot: Slot, res: WorkerResponse): void {
    const job = slot.inflight;
    slot.inflight = null;
    if (job && job.req.id === res.id) {
      if (res.ok) job.resolve({ width: res.width, height: res.height, data: res.data, ms: res.ms, gpu: res.gpu });
      else job.reject(new Error(res.error));
    }
    this.pump();
  }
}
