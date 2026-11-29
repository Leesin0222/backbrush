import { isAnimated, type Settings } from '../engine/settings';
import { Chrome } from './chrome';
import { bayer, livelyBayer } from './bayer';
import { CurveEditor } from './curves';
import { clear, h, pickFiles, toast } from './dom';
import { ExportController } from './export-controller';
import { canEncodeLosslessWebp, probeVideoFormats, type ExportOptions } from './exporter';
import { Gallery } from './gallery';
import { Intro, onboarded } from './intro';
import { Tour } from './tour';
import { t } from './i18n';
import { bindInput } from './input';
import { KeyframeController } from './keyframes-ui';
import { MaskController } from './mask';
import { PaletteLibrary } from './palette-library';
import { PresetGallery } from './preset-gallery';
import { Pwa } from './pwa';
import { BUILTIN_PRESETS } from './presets';
import { PresetController } from './presets-controller';
import { looksLikeProject, ProjectController } from './project';
import { randomSettings } from './randomize';
import { Renderer, type RenderJob } from './renderer';
import { BottomSheet } from './sheet';
import { buildSidebar } from './sidebar';
import { Source } from './source';
import { Store } from './store';
import { Viewer } from './viewer';

/** Target time for an interactive preview frame (~20 fps). */
const DRAFT_BUDGET_MS = 45;
const GPU_KEY = 'backbrush.gpu';

export interface UiState {
  maxSize: number;
  open: Set<string>;
  fxCollapsed: Set<string>;
  extractCount: number;
  playing: boolean;
  time: number;
  presetId: string;
  exportOpts: ExportOptions;
  /** Export in/out points for video sources, seconds. */
  range: { start: number; end: number };
  /** Use the WebGL path for previews when available. */
  gpu: boolean;
}

/**
 * Application core: owns state, the source, playback and the preview loop.
 * Feature areas live in controllers (exports, presets, projects, keyframes, mask, chrome).
 */
export class App {
  readonly store = Store.restore(BUILTIN_PRESETS[0].settings);
  readonly source = new Source();
  readonly renderer = new Renderer();
  readonly viewer: Viewer;
  readonly ui: UiState = {
    maxSize: 2048,
    open: new Set(['source', 'dither', 'palette', 'effects']),
    fxCollapsed: new Set(),
    extractCount: 6,
    playing: false,
    time: 0,
    presetId: '',
    exportOpts: { format: 'png', scale: 0, quality: 0.92, svgTransparent: false, svgDarkestOnly: false, audio: true },
    range: { start: 0, end: 0 },
    gpu: localStorage.getItem(GPU_KEY) !== 'off',
  };
  readonly kf = new KeyframeController(this);
  readonly exports = new ExportController(this);
  readonly presets = new PresetController(this);
  readonly project = new ProjectController(this);
  readonly chrome = new Chrome(this);
  readonly mask: MaskController;
  readonly palettes = new PaletteLibrary(this);
  readonly presetGallery = new PresetGallery(this);
  readonly pwa = new Pwa(this);
  readonly curves = new CurveEditor(this);
  readonly sheet = new BottomSheet();
  readonly intro = new Intro(this);
  readonly tour = new Tour(this);
  /** Whether WebGL2 previews are possible on this device. */
  gpuSupported = false;
  /** Video formats this browser can encode (filled in at startup). */
  videoFormats: Record<'mp4' | 'webm', boolean> = { mp4: true, webm: true };
  /** Lossless WebP encoding (for animated WebP exports). */
  webpAnim = false;
  exporting = false;

  private readonly sidebar = document.getElementById('sidebar')!;
  private readonly status = document.getElementById('status')!;
  private readonly gallery = new Gallery(this);
  private dirty = true;
  private previewBusy = false;
  /** True while a slider is being dragged: previews may render at reduced resolution. */
  private interacting = false;
  /** Duration of the last full-resolution preview, used to pick a draft factor. */
  private lastFullMs = 0;
  private lastTick = 0;
  private lastFrameIndex = -1;
  private lastVideoTime = -1;

  constructor() {
    this.viewer = new Viewer(document.getElementById('stage')!);
    document.querySelector('#drop .drop-box')!.prepend(livelyBayer({ size: 132, sticker: true }));
    this.busy = h('div', { id: 'busy', class: 'busy', hidden: true }, bayer('ball', { size: 120, sticker: true, className: 'rolling' }), h('span', {}));
    this.compareBar = h('div', { id: 'compare-bar', hidden: true });
    document.getElementById('stage')!.append(this.busy, this.compareBar);
    this.setBusy(t('Loading…'));
    this.mask = new MaskController(this);
    this.viewer.onZoom = (z) => this.chrome.setZoomLabel(z);
    this.store.subscribe((kind) => {
      if (kind === 'structure') {
        this.renderSidebar();
        this.chrome.updateMarkers();
        this.curves.rebuild();
      }
      this.chrome.updateToolbar();
      this.curves.draw();
      this.requestRender();
    });
    this.chrome.buildTopbar();
    this.chrome.buildTimeline();
    this.renderSidebar();
    this.localizeStatic();
    bindInput(this);
    this.bindDraftMode();
    void canEncodeLosslessWebp().then((ok) => {
      this.webpAnim = ok;
      this.refresh(true);
    });
    void probeVideoFormats().then((f) => {
      this.videoFormats = f;
      this.refresh(true);
    });
    void this.renderer.gpuReady.then((ok) => {
      this.gpuSupported = ok;
      this.refresh(true);
    });
    const sharedLook = this.presets.applyFromUrl();
    const sharedFile = new URLSearchParams(location.search).has('shared');
    const installed = window.matchMedia('(display-mode: standalone)').matches;
    // first visit: the welcome page, unless someone sent a look or a file
    if (!onboarded() && !sharedLook && !sharedFile && !installed) this.intro.open();
    // a file shared from another app replaces the sample
    void this.pwa.start().then(async (shared) => {
      if (!shared) await this.loadDemo();
      void this.intro.renderLooks();
    });
    requestAnimationFrame((time) => this.tick(time));
  }

  get s(): Settings {
    return this.store.settings;
  }

  get animated(): boolean {
    return isAnimated(this.s);
  }

  get isInteracting(): boolean {
    return this.interacting;
  }

  /** Re-render the sidebar (structural) and/or the preview. */
  refresh(structure = false): void {
    if (structure) this.renderSidebar();
    this.requestRender();
  }

  requestRender(): void {
    this.dirty = true;
    // rAF drives rendering, but browsers pause it for pages they consider hidden
    // (Firefox does this aggressively), so a timer makes sure the frame still happens
    if (!this.kickTimer) {
      this.kickTimer = window.setTimeout(() => {
        this.kickTimer = 0;
        this.maybeRenderPreview();
      }, 60);
    }
  }

  private kickTimer = 0;

  private maybeRenderPreview(): void {
    if (this.dirty && !this.previewBusy && !this.exporting) {
      this.dirty = false;
      void this.renderPreview();
    }
  }

  private renderSidebar(): void {
    const scroll = this.sidebar.scrollTop;
    // the 'toggle' event is async, so read open state straight from the DOM before rebuilding
    this.sidebar.querySelectorAll<HTMLDetailsElement>('details[data-id]').forEach((d) => {
      const id = d.dataset.id!;
      if (d.open) this.ui.open.add(id);
      else this.ui.open.delete(id);
    });
    clear(this.sidebar);
    this.kf.resetBindings();
    this.sidebar.append(...buildSidebar(this));
    this.sidebar.scrollTop = scroll;
  }

  /** Rebuilds every piece of text after a language switch. */
  relocalize(): void {
    this.chrome.buildTopbar();
    this.chrome.buildTimeline();
    this.renderSidebar();
    this.viewer.requestDraw();
    this.localizeStatic();
  }

  /** Text that lives in index.html rather than in rendered components. */
  private localizeStatic(): void {
    document.getElementById('hint')!.textContent = t('Drop an image or video anywhere · ⌘V to paste · G for the algorithm gallery');
    document.querySelector('#drop .drop-label')!.textContent = t('Drop image, video or preset');
    document.getElementById('curves')!.setAttribute('aria-label', t('Keyframe curves'));
    document.getElementById('sidebar')!.setAttribute('aria-label', t('Settings'));
    this.viewer.canvas.setAttribute('aria-label', t('Preview. Arrow keys pan, + and − zoom, F fits.'));
    this.sheet.localize();
    this.curves.rebuild();
  }

  setGpu(on: boolean): void {
    this.ui.gpu = on;
    localStorage.setItem(GPU_KEY, on ? 'on' : 'off');
    this.refresh(true);
  }

  // ───────────────────────── sources ─────────────────────────

  private syncSource(): void {
    document.getElementById('hint')?.classList.toggle('hidden', this.source.name !== 'backbrush-sample');
    this.viewer.setImageSize(this.source.width, this.source.height);
    if (!this.compareWith) this.viewer.setOriginal(this.source.el as CanvasImageSource);
    this.ui.time = 0;
    this.ui.range = { start: 0, end: this.source.duration };
    this.lastFrameIndex = -1;
    this.mask.reset();
    this.viewer.fit();
    this.chrome.updateMarkers();
    this.requestRender();
  }

  async openFile(): Promise<void> {
    const [file] = await pickFiles('image/*,video/*,.backbrush');
    if (file) await this.loadFile(file);
  }

  /** Opens anything the user hands us: projects, images or videos. */
  async loadFile(file: File): Promise<void> {
    if (/\.backbrush$/i.test(file.name) || (await looksLikeProject(file))) return this.project.open(file);
    await this.loadMedia(file);
  }

  private readonly busy: HTMLElement;

  /** What the left side of the compare split shows: the original, or another look. */
  compareWith: { label: string; settings: Settings } | null = null;
  private readonly compareCanvas = document.createElement('canvas');
  private readonly compareBar: HTMLElement;

  /** Sets the left side of the compare split (null: the original). */
  setCompareWith(c: { label: string; settings: Settings } | null): void {
    this.compareWith = c;
    if (!c) this.viewer.setOriginal(this.source.el as CanvasImageSource);
    this.viewer.compareLabels = c ? [c.label, t('Current')] : null;
    this.viewer.requestDraw();
    this.requestRender();
  }

  /** Renders the other look for the compare split at its own pixel size. */
  private async renderCompare(factor: number): Promise<void> {
    const c = this.compareWith;
    if (!c || !this.viewer.compare) return;
    const grab = this.source.grab(c.settings.pixelSize, this.ui.maxSize, factor);
    if (!grab) return;
    const res = await this.renderer.render({ ...grab, settings: c.settings, ...this.frameTime() });
    if (this.compareWith !== c) return;
    const cv = this.compareCanvas;
    cv.width = res.width;
    cv.height = res.height;
    cv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(res.data), res.width, res.height), 0, 0);
    this.viewer.setOriginal(cv);
    this.viewer.requestDraw();
  }

  /** Rebuilds the "left side" picker shown over the stage while comparing. */
  private updateCompareBar(): void {
    const bar = this.compareBar;
    bar.hidden = !this.viewer.compare;
    if (bar.hidden) return;
    const current = this.compareWith ? (this.compareWith.label === t('Pinned look') ? 'pinned' : `preset:${this.compareWith.label}`) : 'original';
    const sel = h(
      'select',
      {
        'aria-label': t('Left side'),
        onchange: () => {
          const v = sel.value;
          if (v === 'original') this.setCompareWith(null);
          else if (v === 'pin') {
            this.setCompareWith({ label: t('Pinned look'), settings: structuredClone(this.s) });
            this.updateCompareBar();
          } else if (v === 'pinned') return;
          else {
            const p = [...BUILTIN_PRESETS, ...this.presets.user].find((x) => `preset:${x.name}` === v);
            if (p) this.setCompareWith({ label: p.name, settings: p.settings });
          }
        },
      },
      h('option', { value: 'original' }, t('Original')),
      this.compareWith?.label === t('Pinned look') ? h('option', { value: 'pinned' }, t('Pinned look')) : null,
      h('option', { value: 'pin' }, t('Pin the current look')),
      h('optgroup', { label: t('Presets') }, ...[...BUILTIN_PRESETS, ...this.presets.user].map((p) => h('option', { value: `preset:${p.name}` }, p.name))),
    );
    sel.value = current;
    bar.replaceChildren(h('span', {}, t('Left side')), sel);
  }

  /** Shows Bayer rolling over the stage with a message (null hides it). */
  setBusy(text: string | null): void {
    this.busy.hidden = text === null;
    this.busy.querySelector('span')!.textContent = text ?? '';
  }

  async loadMedia(file: File, o: { quiet?: boolean } = {}): Promise<void> {
    this.setBusy(t('Opening {name}…', { name: file.name }));
    try {
      await this.source.loadFile(file);
      this.syncSource();
      if (this.source.kind === 'video') {
        this.ui.playing = true;
        this.source.video!.play().catch(() => {}); // a later pause() may interrupt it
        void this.adoptSourceFps();
      }
      this.renderSidebar();
      this.chrome.updateToolbar();
      if (!o.quiet) toast(t('Loaded {name}', { name: file.name }));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('Could not open that file'), 'error');
    } finally {
      this.setBusy(null);
    }
  }

  /** Matches the animation frame rate to a newly loaded video. */
  private async adoptSourceFps(): Promise<void> {
    const version = this.source.version;
    const fps = await this.source.detectFps();
    if (!fps || version !== this.source.version) return;
    const rounded = Math.max(1, Math.min(60, Math.round(fps)));
    if (rounded !== this.s.animation.fps) {
      this.store.update((s) => (s.animation.fps = rounded), 'structure');
      toast(t('Frame rate set to {fps} fps to match the video', { fps: rounded }));
    } else this.refresh(true);
  }

  async startCamera(): Promise<void> {
    try {
      await this.source.startCamera();
      this.ui.playing = true;
      this.syncSource();
      this.renderSidebar();
      this.chrome.updateToolbar();
    } catch {
      toast(t('Camera unavailable or permission denied'), 'error');
    }
  }

  async loadDemo(): Promise<void> {
    try {
      await this.source.loadDemo();
    } catch {
      toast(t('Could not load the sample image'), 'error');
      return;
    } finally {
      this.setBusy(null);
    }
    this.ui.playing = false;
    this.syncSource();
    this.renderSidebar();
    this.chrome.updateToolbar();
  }

  // ───────────────────────── playback ─────────────────────────

  get duration(): number {
    return this.source.kind === 'video' ? this.source.duration : this.source.kind === 'camera' ? 0 : this.s.animation.duration;
  }

  togglePlay(force?: boolean): void {
    const play = force ?? !this.ui.playing;
    if (this.source.kind === 'camera') return;
    this.ui.playing = play;
    const v = this.source.video;
    if (v) play ? v.play().catch(() => {}) : v.pause();
    this.lastTick = performance.now();
    this.chrome.updateToolbar();
    if (this.ui.open.has('animation')) this.renderSidebar();
  }

  async seek(time: number): Promise<void> {
    this.ui.time = Math.max(0, Math.min(this.duration || 0, time));
    if (this.source.kind === 'video') await this.source.seek(this.ui.time);
    this.requestRender();
    this.chrome.updateTimeline();
  }

  /** Sets the export in/out point at the playhead (video). */
  setRangePoint(which: 'start' | 'end'): void {
    const r = { ...this.ui.range };
    r[which] = this.ui.time;
    if (r.end <= r.start) which === 'start' ? (r.end = this.source.duration) : (r.start = 0);
    this.ui.range = r;
    this.chrome.updateMarkers();
    this.refresh(true);
  }

  private tick(now: number): void {
    requestAnimationFrame((time) => this.tick(time));
    const dt = this.lastTick ? (now - this.lastTick) / 1000 : 0;
    this.lastTick = now;
    const fps = Math.max(1, this.s.animation.fps);
    const kind = this.source.kind;
    if (kind === 'video') {
      const v = this.source.video!;
      if (v.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = v.currentTime;
        this.ui.time = v.currentTime;
        this.requestRender();
        this.chrome.updateTimeline();
      }
    } else if (kind === 'camera') {
      this.ui.time += dt;
      this.requestRender();
    } else if (this.ui.playing && !this.exporting) {
      const dur = Math.max(0.1, this.s.animation.duration);
      this.ui.time = (this.ui.time + dt) % dur;
      const fi = Math.floor(this.ui.time * fps);
      if (fi !== this.lastFrameIndex) {
        this.lastFrameIndex = fi;
        if (this.animated) this.requestRender();
        this.chrome.updateTimeline();
      }
    }
    this.maybeRenderPreview();
  }

  /** Time snapped to the animation frame grid, so preview matches export exactly. */
  private frameTime(time = this.ui.time): { time: number; frame: number } {
    const fps = Math.max(1, this.s.animation.fps);
    if (this.source.kind !== 'image') return { time, frame: Math.floor(time * fps) };
    const frame = Math.floor(time * fps + 1e-6);
    return { time: frame / fps, frame };
  }

  currentFrameTime(): { time: number; frame: number } {
    return this.frameTime();
  }

  // ───────────────────────── rendering ─────────────────────────

  /** Factor from processing resolution back to source resolution (for hi-res effects). */
  private effectScale(grabWidth: number): number {
    const k = Math.round(this.source.width / grabWidth) || 1;
    return Math.max(1, Math.min(k, 8, Math.floor(4096 / Math.max(1, grabWidth))));
  }

  /** How much larger than the processing size rendered frames come out. */
  outputFactor(): number {
    if (!this.s.effectsHiRes || !this.s.effects.some((e) => e.enabled)) return 1;
    const proc = this.source.processSize(this.s.pixelSize, this.ui.maxSize);
    return this.effectScale(proc.width);
  }

  /** Everything a worker needs to render the current source at `time`. */
  job(time: number, draft = 1): RenderJob | null {
    const grab = this.source.grab(this.s.pixelSize, this.ui.maxSize, draft);
    return grab ? this.jobFor(grab, time, draft) : null;
  }

  /** A render job for pixels that were captured some other way (e.g. decoded video frames). */
  jobFor(grab: { width: number; height: number; data: Uint8ClampedArray }, time: number, draft = 1): RenderJob {
    const full = this.source.processSize(this.s.pixelSize, this.ui.maxSize);
    return {
      ...grab,
      settings: this.s,
      ...this.frameTime(time),
      resScale: full.width / grab.width,
      effectScale: draft > 1 ? 1 : this.effectScale(grab.width),
      mask: this.mask.bytes(grab.width, grab.height),
      maskOutside: this.mask.outside,
    };
  }

  /**
   * While dragging, render at 1/f resolution if a full render would blow the frame
   * budget. Render cost scales with area, so f = ceil(sqrt(ms / budget)).
   */
  private draftFactor(): number {
    if (!this.interacting || this.source.kind !== 'image' || this.lastFullMs <= DRAFT_BUDGET_MS) return 1;
    return Math.min(4, Math.ceil(Math.sqrt(this.lastFullMs / DRAFT_BUDGET_MS)));
  }

  private bindDraftMode(): void {
    this.sidebar.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).matches('input[type="range"]')) this.interacting = true;
    });
    const end = () => {
      if (!this.interacting) return;
      this.interacting = false;
      this.kf.flush();
      this.requestRender(); // settle on a full-resolution frame
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  private async renderPreview(): Promise<void> {
    const factor = this.draftFactor();
    const job = this.job(this.ui.time, factor);
    if (!job) return;
    this.previewBusy = true;
    try {
      const res = await this.renderer.preview({ ...job, preferGpu: this.ui.gpu && this.gpuSupported });
      if (res) {
        const draft = factor > 1;
        if (!draft) this.lastFullMs = res.ms;
        this.viewer.setOutput(res, draft);
        if (this.compareWith && this.viewer.compare) await this.renderCompare(factor);
        this.status.textContent = [
          `${res.width}×${res.height}`,
          `${res.ms.toFixed(0)} ms`,
          res.gpu ? 'GPU' : '',
          draft ? t('draft 1/{f}', { f: factor }) : '',
          this.mask.active ? t('mask') : '',
        ]
          .filter(Boolean)
          .join(' · ');
        this.status.classList.toggle('draft', draft);
      }
    } catch (e) {
      this.status.textContent = t('Render error');
      console.error(e);
    } finally {
      this.previewBusy = false;
      // settings may have changed while this frame rendered
      if (this.dirty) this.requestRender();
    }
  }

  // ───────────────────────── misc ─────────────────────────

  openGallery(): void {
    this.gallery.toggle();
  }

  toggleCompare(): void {
    this.viewer.compare = !this.viewer.compare;
    this.viewer.requestDraw();
    this.chrome.updateToolbar();
    this.updateCompareBar();
    if (this.viewer.compare && this.compareWith) this.requestRender();
  }

  randomize(): void {
    this.ui.presetId = '';
    this.store.replace(randomSettings(this.s));
  }
}
