import type { Frame } from '../engine/effects';
import type { Settings } from '../engine/settings';
import type { WorkerRequest, WorkerResponse } from '../worker/render.worker';

export interface RenderJob {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  settings: Settings;
  time: number;
  frame: number;
  resScale?: number;
  effectScale?: number;
}

export interface RenderResult extends Frame {
  ms: number;
}

interface Pending {
  req: WorkerRequest;
  preview: boolean;
  resolve: (r: RenderResult | null) => void;
  reject: (e: Error) => void;
}

/**
 * Serialises renders through a single worker. Preview requests coalesce: only
 * the newest queued preview survives, so dragging a slider never builds a backlog.
 */
export class Renderer {
  private worker: Worker;
  private nextId = 1;
  private inflight: Pending | null = null;
  private queue: Pending[] = [];

  constructor() {
    this.worker = new Worker(new URL('../worker/render.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => this.onResult(e.data);
    this.worker.onerror = (e) => {
      const job = this.inflight;
      this.inflight = null;
      job?.reject(new Error(e.message || 'Render worker crashed'));
      this.pump();
    };
  }

  get busy(): boolean {
    return this.inflight !== null || this.queue.length > 0;
  }

  /** Resolves with null if a newer preview replaced this one before it started. */
  preview(job: RenderJob): Promise<RenderResult | null> {
    for (const p of this.queue.filter((q) => q.preview)) p.resolve(null);
    this.queue = this.queue.filter((q) => !q.preview);
    return this.enqueue(job, true);
  }

  async render(job: RenderJob): Promise<RenderResult> {
    const r = await this.enqueue(job, false);
    if (!r) throw new Error('Render cancelled');
    return r;
  }

  private enqueue(job: RenderJob, preview: boolean): Promise<RenderResult | null> {
    return new Promise((resolve, reject) => {
      // copy so cached source frames are never detached by the transfer
      const data = job.data.slice();
      const req: WorkerRequest = { id: this.nextId++, ...job, data, settings: JSON.parse(JSON.stringify(job.settings)) };
      this.queue.push({ req, preview, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    if (this.inflight || this.queue.length === 0) return;
    // exports first so a long export isn't starved by previews
    const idx = this.queue.findIndex((q) => !q.preview);
    const [next] = this.queue.splice(idx >= 0 ? idx : 0, 1);
    this.inflight = next;
    this.worker.postMessage(next.req, [next.req.data.buffer]);
  }

  private onResult(res: WorkerResponse): void {
    const job = this.inflight;
    this.inflight = null;
    if (job && job.req.id === res.id) {
      if (res.ok) job.resolve({ width: res.width, height: res.height, data: res.data, ms: res.ms });
      else job.reject(new Error(res.error));
    }
    this.pump();
  }
}
