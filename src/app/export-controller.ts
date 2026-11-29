import type { Frame } from '../engine/effects';
import type { App } from './app';
import { progressDialog, shareDialog } from './dialog';
import { baseName, download, pickFiles, toast } from './dom';
import {
  copyToClipboard,
  decodeAudio,
  encodeFrames,
  encodeGif,
  encodePlates,
  encodeStill,
  encodeVideo,
  FORMATS,
  orderedFrames,
  zipFiles,
  type ExportOptions,
  type FrameStream,
  type VideoFormat,
} from './exporter';
import { t } from './i18n';
import { grabFile } from './source';
import type { RenderJob } from './renderer';
import { FrameReader } from './video-reader';

function sameBytes(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  const x = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2);
  const y = new Uint32Array(b.buffer, b.byteOffset, b.byteLength >> 2);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** All export flows: stills, animations (GIF/MP4/WebM), clipboard and batch. */
export class ExportController {
  constructor(private app: App) {}

  /** Requested export scale relative to the processing resolution. */
  scale(): number {
    const s = this.app.ui.exportOpts.scale;
    return s === 0 ? this.app.s.pixelSize : s;
  }

  /** Scale to apply to rendered frames (which may already be upscaled for hi-res effects). */
  private frameScale(format: string): number {
    const s = this.scale() / this.app.outputFactor();
    return format === 'svg' ? s : Math.max(1, Math.round(s));
  }

  /** Time span that animated exports cover. Videos honour the in/out range. */
  span(): { start: number; end: number } {
    const app = this.app;
    if (app.source.kind === 'video') {
      const d = app.source.duration;
      const start = Math.min(Math.max(0, app.ui.range.start), d);
      const end = app.ui.range.end > start ? Math.min(app.ui.range.end, d) : d;
      return { start, end };
    }
    return { start: 0, end: app.s.animation.duration };
  }

  frameCount(): number {
    const fps = Math.max(1, this.app.s.animation.fps);
    const { start, end } = this.span();
    return Math.max(1, this.app.source.kind === 'video' ? Math.floor((end - start) * fps) : Math.round((end - start) * fps));
  }

  /** Whether this export's frames come from the GPU (decided on frame 0, rechecked as it goes). */
  private gpuMode: 'try' | 'on' | 'off' = 'off';
  /** How the last animated export rendered, for the status line and tests. */
  lastExportGpu = false;

  /**
   * GPU renders are used only while they match the CPU renderer exactly: frame 0 and
   * every 24th frame are rendered both ways, and any difference switches back to the CPU.
   */
  private async renderFrame(job: RenderJob, i: number): Promise<Frame> {
    const r = this.app.renderer;
    if (this.gpuMode === 'off') return r.render(job);
    const check = i % 24 === 0;
    if (this.gpuMode === 'try' && !check) return r.render(job);
    const [gpu, cpu] = await Promise.all([r.renderGpu(job), check ? r.render(job) : null]);
    if (!cpu) return gpu;
    const same = gpu.gpu && gpu.data.length === cpu.data.length && sameBytes(gpu.data, cpu.data);
    this.gpuMode = same ? 'on' : 'off';
    this.lastExportGpu = same;
    return cpu;
  }

  private async renderAt(time: number): Promise<Frame> {
    const job = this.app.job(time);
    if (!job) throw new Error(t('No source loaded'));
    return this.app.renderer.render(job);
  }

  async copyImage(): Promise<void> {
    try {
      await copyToClipboard(await this.renderAt(this.app.ui.time), this.frameScale('png'));
      toast(t('Copied PNG to clipboard'));
    } catch {
      toast(t('Clipboard is not available here'), 'error');
    }
  }

  /** Renders and encodes the current export settings. Null when cancelled or failed (already reported). */
  private async produce(): Promise<{ blob: Blob; name: string; message: string } | null> {
    const app = this.app;
    if (app.exporting) return null;
    const o = { ...app.ui.exportOpts, scale: this.frameScale(app.ui.exportOpts.format) };
    const fmt = FORMATS.find((f) => f.value === o.format)!;
    const name = baseName(app.source.name);
    const label = fmt.label.replace(/ \(.*\)$/, '');
    if (!fmt.animated) {
      try {
        const frame = await this.renderAt(app.ui.time);
        const blob = o.format === 'plates' ? await encodePlates(frame, app.s.palette.colors, o.scale) : await encodeStill(frame, o);
        return {
          blob,
          name: o.format === 'plates' ? `${name}-plates.zip` : `${name}-dithered.${fmt.ext}`,
          message: t('Exported {fmt} · {size} KB', { fmt: label, size: (blob.size / 1024).toFixed(0) }),
        };
      } catch (e) {
        toast(e instanceof Error ? e.message : t('Export failed'), 'error');
        return null;
      }
    }

    const fps = Math.max(1, app.s.animation.fps);
    const count = this.frameCount();
    const { start } = this.span();
    const wasPlaying = app.ui.playing;
    const resumeTime = app.ui.time;
    app.togglePlay(false);
    app.exporting = true;
    const ctrl = new AbortController();
    const dialog = progressDialog(t('Rendering {fmt}…', { fmt: label }), () => ctrl.abort());
    const kind = app.source.kind;
    // Video files are decoded frame-exactly with WebCodecs when possible; otherwise the
    // <video> element is seeked frame by frame. Either way rendering fans out across workers.
    const reader = kind === 'video' && app.source.file ? await FrameReader.open(app.source.file) : null;
    const decoded = reader?.at(Array.from({ length: count }, (_, i) => start + i / fps));
    const frames = orderedFrames(
      count,
      app.renderer.parallelism + 1,
      async (i) => {
        const time = start + i / fps;
        if (decoded) {
          const r = await decoded.next();
          if (r.done) throw new Error(t('The video ended early'));
          return app.jobFor(app.source.grabFrom(r.value, app.s.pixelSize, app.ui.maxSize), time);
        }
        if (kind === 'video') await app.source.seek(time);
        else if (kind === 'camera') await new Promise((r) => setTimeout(r, 1000 / fps));
        const job = app.job(time);
        if (!job) throw new Error(t('No source loaded'));
        return job;
      },
      async (job, i) => {
        const f = await this.renderFrame(job, i);
        if (i % 4 === 0) app.viewer.setOutput(f);
        return f;
      },
      ctrl.signal,
    );
    this.gpuMode = app.gpuSupported && app.ui.gpu ? 'try' : 'off';
    this.lastExportGpu = false;
    const stream: FrameStream = { count, fps, frames };
    try {
      let audio: AudioBuffer | null = null;
      const video = o.format === 'mp4' || o.format === 'webm';
      if (video && kind === 'video' && app.source.file && app.ui.exportOpts.audio !== false) {
        dialog.label(t('Decoding audio…'));
        audio = await decodeAudio(app.source.file);
      }
      const blob = video
        ? await encodeVideo(o.format as VideoFormat, stream, o.scale, dialog.progress, ctrl.signal, audio, start)
        : o.format === 'gif'
          ? await encodeGif(stream, o.scale, dialog.progress, ctrl.signal)
          : await encodeFrames(o.format as 'apng' | 'webpanim' | 'sheet', stream, o.scale, `${name}-dithered`, dialog.progress, ctrl.signal);
      return {
        blob,
        name: `${name}-dithered${o.format === 'sheet' ? '-sheet' : ''}.${fmt.ext}`,
        message: t('Exported {n} frames{audio} · {size} MB', {
          n: count,
          audio: audio ? t(' + audio') : '',
          size: (blob.size / 1024 / 1024).toFixed(2),
        }),
      };
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        console.error('Export failed', e);
        toast(e instanceof Error ? e.message : t('Export failed'), 'error');
      }
      return null;
    } finally {
      await decoded?.return(undefined);
      dialog.close();
      app.exporting = false;
      await app.seek(resumeTime);
      if (wasPlaying) app.togglePlay(true);
    }
  }

  async exportCurrent(): Promise<void> {
    const r = await this.produce();
    if (!r) return;
    download(r.blob, r.name);
    toast(r.message, 'info', 'happy');
  }

  /**
   * Mean brightness (0..255) of the decoded frame at each time. A diagnostic used by
   * the end-to-end tests to check frame accuracy; null when WebCodecs can't decode it.
   */
  async probeFrames(times: number[]): Promise<number[] | null> {
    const file = this.app.source.file;
    const reader = file && this.app.source.kind === 'video' ? await FrameReader.open(file) : null;
    if (!reader) return null;
    const out: number[] = [];
    for await (const frame of reader.at(times)) {
      const g = this.app.source.grabFrom(frame, 4, 64);
      let sum = 0;
      for (let i = 0; i < g.data.length; i += 4) sum += g.data[i];
      out.push(sum / (g.data.length / 4));
    }
    return out;
  }

  /** True when the browser can hand files to the OS share sheet (mostly phones). */
  canShareFiles(): boolean {
    try {
      return typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 'x.png', { type: 'image/png' })] });
    } catch {
      return false;
    }
  }

  /** Exports, then opens the system share sheet (Instagram, Messages, AirDrop…). */
  async share(): Promise<void> {
    const r = await this.produce();
    if (!r) return;
    const file = new File([r.blob], r.name, { type: r.blob.type });
    if (!navigator.canShare?.({ files: [file] })) {
      download(r.blob, r.name);
      toast(t('Sharing isn’t available here, so the file was downloaded'));
      return;
    }
    try {
      await navigator.share({ files: [file], title: 'Backbrush' });
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError') return;
      // long renders can outlive the tap that started them; ask for a fresh tap
      if (err.name === 'NotAllowedError') shareDialog(file);
      else {
        download(r.blob, r.name);
        toast(r.message);
      }
    }
  }

  async batch(): Promise<void> {
    const app = this.app;
    const files = (await pickFiles('image/*', true)).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    const fmt = app.ui.exportOpts.format;
    const still = FORMATS.find((f) => f.value === fmt)?.animated ? 'png' : fmt;
    const o = { ...app.ui.exportOpts, format: still, scale: this.scale() } as ExportOptions;
    const hiRes = app.s.effectsHiRes && app.s.effects.some((e) => e.enabled);
    const ctrl = new AbortController();
    const dialog = progressDialog(t('Batch: {n} images → {fmt}', { n: files.length, fmt: still.toUpperCase() }), () => ctrl.abort());
    app.exporting = true;
    const out: { name: string; data: Uint8Array }[] = [];
    let done = 0;
    try {
      // images are independent: render them in parallel across the worker pool
      const queue = files.map((file, i) => ({ file, i }));
      const results: ({ name: string; data: Uint8Array } | undefined)[] = [];
      const worker = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          if (ctrl.signal.aborted) throw new DOMException('cancelled', 'AbortError');
          const grab = await grabFile(next.file, app.s.pixelSize, app.ui.maxSize);
          const k = hiRes ? Math.max(1, Math.min(8, app.s.pixelSize, Math.floor(4096 / grab.width))) : 1;
          const frame = await app.renderer.render({ ...grab, settings: app.s, time: 0, frame: 0, effectScale: k });
          const fs = o.scale / k;
          const blob = await encodeStill(frame, { ...o, scale: still === 'svg' ? fs : Math.max(1, Math.round(fs)) });
          results[next.i] = { name: `${baseName(next.file.name)}.${still}`, data: new Uint8Array(await blob.arrayBuffer()) };
          dialog.progress(++done, files.length);
        }
      };
      await Promise.all(Array.from({ length: Math.min(files.length, app.renderer.parallelism) }, worker));
      out.push(...(results.filter(Boolean) as { name: string; data: Uint8Array }[]));
      download(zipFiles(out), `backbrush-batch-${files.length}.zip`);
      toast(t('Processed {n} images', { n: files.length }), 'info', 'happy');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast(e instanceof Error ? e.message : t('Batch failed'), 'error');
    } finally {
      dialog.close();
      app.exporting = false;
      app.requestRender();
    }
  }
}
