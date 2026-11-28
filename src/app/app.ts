import { ALGORITHMS } from '../engine/dither';
import { isAnimated, type Settings } from '../engine/settings';
import { evaluate, getPath, keyAt, pruneTracks, removeKeyAt, upsertKey } from '../engine/keyframes';
import type { KeyframeHooks } from './controls';
import { askConfirm, askText } from './dialog';
import { buildProject, isProject, readProject } from './project';
import type { Frame } from '../engine/effects';
import { baseName, clear, download, h, pickFiles, toast } from './dom';
import {
  copyToClipboard,
  encodeGif,
  encodeMp4,
  decodeAudio,
  encodeStill,
  FORMATS,
  zipFiles,
  type ExportOptions,
  type FrameSource,
} from './exporter';
import { BUILTIN_PRESETS, loadUserPresets, parsePresetFile, presetFile, saveUserPresets, type Preset } from './presets';
import { Renderer } from './renderer';
import { randomSettings } from './randomize';
import { buildSidebar } from './sidebar';
import { Gallery } from './gallery';
import { grabFile, Source } from './source';
import { Store } from './store';
import { Viewer } from './viewer';

/** Target time for an interactive preview frame (~20 fps). */
const DRAFT_BUDGET_MS = 45;

interface UiState {
  maxSize: number;
  open: Set<string>;
  fxCollapsed: Set<string>;
  extractCount: number;
  playing: boolean;
  time: number;
  presetId: string;
  exportOpts: ExportOptions;
}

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
  };
  private userPresets: Preset[] = loadUserPresets();
  private sidebar = document.getElementById('sidebar')!;
  private status = document.getElementById('status')!;
  private dirty = true;
  private previewBusy = false;
  /** True while a slider is being dragged: previews may render at reduced resolution. */
  private interacting = false;
  /** Duration of the last full-resolution preview, used to pick a draft factor. */
  private lastFullMs = 0;
  private readonly gallery = new Gallery(this);
  private lastTick = 0;
  private lastFrameIndex = -1;
  private lastVideoTime = -1;
  private exporting = false;
  /** Live updaters for keyframed sliders, rebuilt with the sidebar. */
  private kfBindings = new Map<string, (v: number, atKey: boolean) => void>();

  constructor() {
    this.viewer = new Viewer(document.getElementById('stage')!);
    this.viewer.onZoom = (z) => {
      const el = document.getElementById('zoom-label');
      if (el) el.textContent = `${Math.round(z * 100)}%`;
    };
    this.store.subscribe((kind) => {
      if (kind === 'structure') {
        this.renderSidebar();
        this.updateMarkers();
      }
      this.updateToolbar();
      this.requestRender();
    });
    this.buildTopbar();
    this.buildTimeline();
    this.updateTimeline();
    this.renderSidebar();
    this.bindGlobal();
    this.bindDraftMode();
    void this.loadDemo();
    requestAnimationFrame((t) => this.tick(t));
  }

  get s(): Settings {
    return this.store.settings;
  }

  get animated(): boolean {
    return isAnimated(this.s);
  }

  /** Re-render the sidebar (structural) and/or the preview. */
  refresh(structure = false): void {
    if (structure) this.renderSidebar();
    this.requestRender();
  }

  requestRender(): void {
    this.dirty = true;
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
    this.kfBindings.clear();
    this.sidebar.append(...buildSidebar(this));
    this.sidebar.scrollTop = scroll;
  }

  // ───────────────────────── sources ─────────────────────────

  private syncSource(): void {
    document.getElementById('hint')?.classList.toggle('hidden', this.source.name !== 'backbrush-sample');
    this.viewer.setImageSize(this.source.width, this.source.height);
    this.viewer.setOriginal(this.source.el as CanvasImageSource);
    this.ui.time = 0;
    this.lastFrameIndex = -1;
    this.viewer.fit();
    this.updateMarkers();
    this.requestRender();
  }

  async openFile(): Promise<void> {
    const [file] = await pickFiles('image/*,video/*,.backbrush');
    if (file) await this.loadFile(file);
  }

  async loadFile(file: File): Promise<void> {
    if (/\.backbrush$/i.test(file.name) || (await looksLikeProject(file))) return this.openProject(file);
    try {
      await this.source.loadFile(file);
      this.syncSource();
      if (this.source.kind === 'video') {
        this.ui.playing = true;
        void this.source.video!.play();
      }
      this.renderSidebar();
      this.updateToolbar();
      toast(`Loaded ${file.name}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not open that file', 'error');
    }
  }

  async startCamera(): Promise<void> {
    try {
      await this.source.startCamera();
      this.ui.playing = true;
      this.syncSource();
      this.renderSidebar();
      this.updateToolbar();
    } catch {
      toast('Camera unavailable or permission denied', 'error');
    }
  }

  async loadDemo(): Promise<void> {
    try {
      await this.source.loadDemo();
    } catch {
      toast('Could not load the sample image', 'error');
      return;
    }
    this.ui.playing = false;
    this.syncSource();
    this.renderSidebar();
    this.updateToolbar();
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
    if (v) play ? void v.play() : v.pause();
    this.lastTick = performance.now();
    this.updateToolbar();
    this.renderSidebarIfOpen('animation');
  }

  private renderSidebarIfOpen(id: string): void {
    if (this.ui.open.has(id)) this.renderSidebar();
  }

  async seek(t: number): Promise<void> {
    this.ui.time = Math.max(0, Math.min(this.duration || 0, t));
    if (this.source.kind === 'video') await this.source.seek(this.ui.time);
    this.requestRender();
    this.updateTimeline();
  }

  private tick(now: number): void {
    requestAnimationFrame((t) => this.tick(t));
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
        this.updateTimeline();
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
        this.updateTimeline();
      }
    }
    if (this.dirty && !this.previewBusy && !this.exporting) {
      this.dirty = false;
      void this.renderPreview();
    }
  }

  // ───────────────────────── keyframes ─────────────────────────

  private get kfEps(): number {
    return 0.5 / Math.max(1, this.s.animation.fps);
  }

  /** Playhead time that keys are written at (snapped to frames for stills). */
  keyTime(): number {
    return this.frameTime().time;
  }

  keyframeHooks(path: string): KeyframeHooks {
    const track = this.s.keyframes[path];
    return {
      state: !track?.length ? 'none' : keyAt(track, this.keyTime(), this.kfEps) ? 'key' : 'track',
      toggle: () => this.toggleKey(path),
      bind: (fn) => this.kfBindings.set(path, fn),
    };
  }

  /** What a control should show: the animated value when the parameter is keyframed. */
  displayValue(path: string, fallback: number): number {
    const track = this.s.keyframes[path];
    return track?.length ? evaluate(track, this.keyTime()) : fallback;
  }

  toggleKey(path: string): void {
    const t = this.keyTime();
    const eps = this.kfEps;
    this.store.update((s) => {
      const track = s.keyframes[path];
      if (track && keyAt(track, t, eps)) {
        const rest = removeKeyAt(track, t, eps);
        if (rest.length) s.keyframes[path] = rest;
        else delete s.keyframes[path];
      } else {
        const v = track?.length ? evaluate(track, t) : (getPath(s, path) ?? 0);
        s.keyframes[path] = upsertKey(track, t, v, eps);
      }
    }, 'structure');
  }

  /** Slider input for a keyframeable parameter: writes a key when it is animated. */
  setParam(path: string, v: number, setStatic: (s: Settings) => void): void {
    const animated = !!this.s.keyframes[path]?.length;
    this.store.update((s) => {
      const track = s.keyframes[path];
      if (track?.length) s.keyframes[path] = upsertKey(track, this.keyTime(), v, this.kfEps);
      else setStatic(s);
    });
    if (animated) {
      this.updateMarkers();
      // the key list in the sidebar is now stale; rebuild once the drag ends
      this.kfStale = true;
      if (!this.interacting) this.flushKeyframeUi();
    }
  }

  private kfStale = false;
  private flushKeyframeUi(): void {
    if (!this.kfStale) return;
    this.kfStale = false;
    this.renderSidebar();
  }

  /** Removes structure (e.g. an effect) and any tracks that pointed at it. */
  pruneKeyframes(s: Settings): void {
    s.keyframes = pruneTracks(s);
  }

  private refreshAnimatedControls(): void {
    if (!this.kfBindings.size) return;
    const t = this.keyTime();
    for (const [path, fn] of this.kfBindings) {
      const track = this.s.keyframes[path];
      if (track?.length) fn(evaluate(track, t), !!keyAt(track, t, this.kfEps));
    }
  }

  /** Factor from processing resolution back to source resolution (for hi-res effects). */
  private effectScale(grabWidth: number): number {
    const k = Math.round(this.source.width / grabWidth) || 1;
    return Math.max(1, Math.min(k, 8, Math.floor(4096 / Math.max(1, grabWidth))));
  }

  /** How much larger than the processing size rendered frames come out. */
  private outputFactor(): number {
    if (!this.s.effectsHiRes || !this.s.effects.some((e) => e.enabled)) return 1;
    const proc = this.source.processSize(this.s.pixelSize, this.ui.maxSize);
    return this.effectScale(proc.width);
  }

  /** Time snapped to the animation frame grid, so preview matches export exactly. */
  private frameTime(t = this.ui.time): { time: number; frame: number } {
    const fps = Math.max(1, this.s.animation.fps);
    if (this.source.kind !== 'image') return { time: t, frame: Math.floor(t * fps) };
    const frame = Math.floor(t * fps + 1e-6);
    return { time: frame / fps, frame };
  }

  currentFrameTime(): { time: number; frame: number } {
    return this.frameTime();
  }

  openGallery(): void {
    this.gallery.toggle();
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
      this.flushKeyframeUi();
      this.requestRender(); // settle on a full-resolution frame
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  private async renderPreview(): Promise<void> {
    const factor = this.draftFactor();
    const grab = this.source.grab(this.s.pixelSize, this.ui.maxSize, factor);
    if (!grab) return;
    const full = this.source.processSize(this.s.pixelSize, this.ui.maxSize);
    const resScale = full.width / grab.width;
    this.previewBusy = true;
    try {
      const res = await this.renderer.preview({
        ...grab,
        settings: this.s,
        ...this.frameTime(),
        resScale,
        effectScale: factor > 1 ? 1 : this.effectScale(grab.width),
      });
      if (res) {
        const draft = factor > 1;
        if (!draft) this.lastFullMs = res.ms;
        this.viewer.setOutput(res, draft);
        this.status.textContent = `${res.width}×${res.height} · ${res.ms.toFixed(0)} ms${draft ? ` · draft 1/${factor}` : ''}`;
        this.status.classList.toggle('draft', draft);
      }
    } catch (e) {
      this.status.textContent = 'Render error';
      console.error(e);
    } finally {
      this.previewBusy = false;
    }
  }

  // ───────────────────────── export ─────────────────────────

  exportScale(): number {
    const s = this.ui.exportOpts.scale;
    return s === 0 ? this.s.pixelSize : s;
  }

  /** Export scale applied to rendered frames (which may already be upscaled for hi-res effects). */
  private frameScale(format: string): number {
    const k = this.outputFactor();
    const s = this.exportScale() / k;
    return format === 'svg' ? s : Math.max(1, Math.round(s));
  }

  exportFrameCount(): number {
    const fps = Math.max(1, this.s.animation.fps);
    if (this.source.kind === 'video') return Math.max(1, Math.floor(this.source.duration * fps));
    return Math.max(1, Math.round(this.s.animation.duration * fps));
  }

  private async renderAt(t: number): Promise<Frame> {
    const grab = this.source.grab(this.s.pixelSize, this.ui.maxSize);
    if (!grab) throw new Error('No source loaded');
    return this.renderer.render({ ...grab, settings: this.s, ...this.frameTime(t), effectScale: this.effectScale(grab.width) });
  }

  async copyImage(): Promise<void> {
    try {
      await copyToClipboard(await this.renderAt(this.ui.time), this.frameScale('png'));
      toast('Copied PNG to clipboard');
    } catch {
      toast('Clipboard is not available here', 'error');
    }
  }

  async exportCurrent(): Promise<void> {
    if (this.exporting) return;
    const o = { ...this.ui.exportOpts, scale: this.frameScale(this.ui.exportOpts.format) };
    const fmt = FORMATS.find((f) => f.value === o.format)!;
    const name = baseName(this.source.name);
    if (!fmt.animated) {
      try {
        const blob = await encodeStill(await this.renderAt(this.ui.time), o);
        download(blob, `${name}-dithered.${o.format}`);
        toast(`Exported ${o.format.toUpperCase()} · ${(blob.size / 1024).toFixed(0)} KB`);
      } catch (e) {
        toast(e instanceof Error ? e.message : 'Export failed', 'error');
      }
      return;
    }

    const fps = Math.max(1, this.s.animation.fps);
    const count = this.exportFrameCount();
    const wasPlaying = this.ui.playing;
    const resumeTime = this.ui.time;
    this.togglePlay(false);
    this.exporting = true;
    const ctrl = new AbortController();
    const dialog = progressDialog(`Rendering ${fmt.label.split(' ')[0]}…`, () => ctrl.abort());
    const src: FrameSource = {
      count,
      fps,
      get: async (i) => {
        const t = i / fps;
        if (this.source.kind === 'video') await this.source.seek(t);
        else if (this.source.kind === 'camera') await new Promise((r) => setTimeout(r, 1000 / fps));
        const f = await this.renderAt(t);
        if (i % 4 === 0) this.viewer.setOutput(f);
        return f;
      },
    };
    try {
      let audio: AudioBuffer | null = null;
      if (o.format === 'mp4' && this.source.kind === 'video' && this.source.file && this.ui.exportOpts.audio) {
        dialog.label('Decoding audio…');
        audio = await decodeAudio(this.source.file);
      }
      const blob =
        o.format === 'gif'
          ? await encodeGif(src, o.scale, dialog.progress, ctrl.signal)
          : await encodeMp4(src, o.scale, dialog.progress, ctrl.signal, audio);
      download(blob, `${name}-dithered.${o.format}`);
      toast(`Exported ${count} frames${audio ? ' + audio' : ''} · ${(blob.size / 1024 / 1024).toFixed(2)} MB`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast(e instanceof Error ? e.message : 'Export failed', 'error');
    } finally {
      dialog.close();
      this.exporting = false;
      await this.seek(resumeTime);
      if (wasPlaying) this.togglePlay(true);
    }
  }

  async batch(): Promise<void> {
    const files = (await pickFiles('image/*', true)).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    const fmt = this.ui.exportOpts.format;
    const still = FORMATS.find((f) => f.value === fmt)?.animated ? 'png' : fmt;
    const o = { ...this.ui.exportOpts, format: still, scale: this.exportScale() } as ExportOptions;
    const hiRes = this.s.effectsHiRes && this.s.effects.some((e) => e.enabled);
    const ctrl = new AbortController();
    const dialog = progressDialog(`Batch: ${files.length} images → ${still.toUpperCase()}`, () => ctrl.abort());
    this.exporting = true;
    const out: { name: string; data: Uint8Array }[] = [];
    try {
      for (let i = 0; i < files.length; i++) {
        if (ctrl.signal.aborted) throw new DOMException('cancelled', 'AbortError');
        const grab = await grabFile(files[i], this.s.pixelSize, this.ui.maxSize);
        const k = hiRes ? Math.max(1, Math.min(8, this.s.pixelSize, Math.floor(4096 / grab.width))) : 1;
        const frame = await this.renderer.render({ ...grab, settings: this.s, time: 0, frame: 0, effectScale: k });
        const fs = o.scale / k;
        const blob = await encodeStill(frame, { ...o, scale: still === 'svg' ? fs : Math.max(1, Math.round(fs)) });
        out.push({ name: `${baseName(files[i].name)}.${still}`, data: new Uint8Array(await blob.arrayBuffer()) });
        dialog.progress(i + 1, files.length);
      }
      download(zipFiles(out), `backbrush-batch-${files.length}.zip`);
      toast(`Processed ${files.length} images`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast(e instanceof Error ? e.message : 'Batch failed', 'error');
    } finally {
      dialog.close();
      this.exporting = false;
      this.requestRender();
    }
  }

  // ───────────────────────── presets ─────────────────────────

  private allPresets(): Preset[] {
    return [...BUILTIN_PRESETS, ...this.userPresets];
  }

  applyPreset(id: string): void {
    const p = this.allPresets().find((x) => x.id === id);
    if (!p) return;
    this.ui.presetId = id;
    this.store.replace(structuredClone(p.settings));
    toast(`Preset: ${p.name}`);
  }

  async savePreset(): Promise<void> {
    const name = await askText('Save preset', 'My preset', 'Saved in this browser. Use Share to export it as a file.');
    if (!name) return;
    const p: Preset = { id: 'user:' + Date.now().toString(36), name, builtin: false, settings: structuredClone(this.s) };
    this.userPresets.push(p);
    saveUserPresets(this.userPresets);
    this.ui.presetId = p.id;
    this.buildTopbar();
    toast(`Saved preset “${name}”`);
  }

  async deletePreset(): Promise<void> {
    const p = this.userPresets.find((x) => x.id === this.ui.presetId);
    if (!p || !(await askConfirm(`Delete preset “${p.name}”?`, 'This cannot be undone.'))) return;
    this.userPresets = this.userPresets.filter((x) => x !== p);
    saveUserPresets(this.userPresets);
    this.ui.presetId = '';
    this.buildTopbar();
  }

  async importPreset(): Promise<void> {
    const [file] = await pickFiles('.json,application/json');
    if (!file) return;
    try {
      const { name, settings } = parsePresetFile(await file.text());
      const p: Preset = { id: 'user:' + Date.now().toString(36), name, builtin: false, settings };
      this.userPresets.push(p);
      saveUserPresets(this.userPresets);
      this.buildTopbar();
      this.applyPreset(p.id);
    } catch {
      toast('That file is not a valid preset', 'error');
    }
  }

  exportPreset(): void {
    const p = this.allPresets().find((x) => x.id === this.ui.presetId);
    const name = p?.name ?? 'backbrush-preset';
    download(presetFile(name, this.s), `${baseName(name).replace(/\s+/g, '-').toLowerCase()}.json`);
  }

  // ───────────────────────── projects ─────────────────────────

  async saveProject(): Promise<void> {
    if (this.source.kind === 'camera') {
      toast('Camera input can’t be saved in a project — settings only', 'info');
    }
    try {
      const name = baseName(this.source.name);
      const { blob, embedded } = await buildProject(name, this.s, { maxSize: this.ui.maxSize }, { name: this.source.name, file: this.source.file });
      download(blob, `${name}.backbrush`);
      toast(embedded ? `Saved project · ${(blob.size / 1024 / 1024).toFixed(1)} MB` : 'Saved project (settings only)');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save the project', 'error');
    }
  }

  async openProject(file: File): Promise<void> {
    try {
      const raw = JSON.parse(await file.text());
      if (!isProject(raw)) throw new Error('Not a Backbrush project');
      const { settings, maxSize, file: media } = await readProject(raw);
      if (maxSize) this.ui.maxSize = maxSize;
      if (media) {
        await this.source.loadFile(media);
        this.syncSource();
        if (this.source.kind === 'video') {
          this.ui.playing = true;
          void this.source.video!.play();
        }
      }
      this.ui.presetId = '';
      this.store.replace(settings);
      toast(`Opened ${raw.name || file.name}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not open that project', 'error');
    }
  }

  // ───────────────────────── chrome ─────────────────────────

  private buildTopbar(): void {
    const bar = document.getElementById('topbar')!;
    clear(bar);
    const presetSel = h(
      'select',
      { class: 'preset-select', title: 'Presets', onchange: () => this.applyPreset(presetSel.value) },
      h('option', { value: '' }, 'Presets…'),
      h('optgroup', { label: 'Built-in' }, ...BUILTIN_PRESETS.map((p) => h('option', { value: p.id }, p.name))),
      this.userPresets.length
        ? h('optgroup', { label: 'Yours' }, ...this.userPresets.map((p) => h('option', { value: p.id }, p.name)))
        : null,
    );
    presetSel.value = this.ui.presetId;
    const isUser = this.ui.presetId.startsWith('user:');
    bar.append(
      h('div', { class: 'brand' }, h('span', { class: 'logo' }, '▚'), 'BACKBRUSH'),
      h(
        'div',
        { class: 'group' },
        presetSel,
        h('button', { class: 'btn small', title: 'Save current settings as a preset', onclick: () => this.savePreset() }, 'Save'),
        h('button', { class: 'btn small ghost', title: 'Import preset (.json)', onclick: () => this.importPreset() }, 'Import'),
        h('button', { class: 'btn small ghost', title: 'Download preset (.json)', onclick: () => this.exportPreset() }, 'Share'),
        isUser ? h('button', { class: 'btn small ghost danger', onclick: () => this.deletePreset() }, 'Delete') : null,
      ),
      h('div', { class: 'spacer' }),
      h(
        'div',
        { class: 'group' },
        h('button', { id: 'undo', class: 'btn small ghost', title: 'Undo (⌘Z)', onclick: () => this.store.undo() }, '↶'),
        h('button', { id: 'redo', class: 'btn small ghost', title: 'Redo (⇧⌘Z)', onclick: () => this.store.redo() }, '↷'),
        h('button', { id: 'compare', class: 'btn small', title: 'Before / after (B)', onclick: () => this.toggleCompare() }, 'Compare'),
        h('button', { class: 'btn small', title: 'Randomize dither & palette (R)', onclick: () => this.randomize() }, 'Surprise'),
        h('button', { class: 'btn small accent', title: 'Export (⌘E)', onclick: () => this.exportCurrent() }, 'Export'),
      ),
    );
    this.updateToolbar();
  }

  private buildTimeline(): void {
    const bar = document.getElementById('timeline')!;
    bar.append(
      h('button', { id: 'play', class: 'btn icon', title: 'Play / pause (Space)', onclick: () => this.togglePlay() }, '▶'),
      h(
        'div',
        { class: 'scrub-wrap' },
        h('input', {
          id: 'scrub',
          type: 'range',
          min: 0,
          max: 1,
          step: 0.001,
          value: '0',
          'aria-label': 'Timeline',
          oninput: (e: Event) => void this.seek(+(e.target as HTMLInputElement).value * (this.duration || 0)),
        }),
        h('div', { id: 'kf-markers' }),
      ),
      h('span', { id: 'time', class: 'mono' }, '0.00s'),
      h('span', { class: 'sep' }),
      h('button', { class: 'btn icon', title: 'Zoom out (-)', onclick: () => this.viewer.setZoom(this.viewer.zoom / 1.25) }, '−'),
      h('button', { id: 'zoom-label', class: 'btn small ghost mono', title: 'Fit (F) · 100% (1)', onclick: () => this.viewer.fit() }, '100%'),
      h('button', { class: 'btn icon', title: 'Zoom in (+)', onclick: () => this.viewer.setZoom(this.viewer.zoom * 1.25) }, '+'),
    );
  }

  private updateTimeline(): void {
    const dur = this.duration;
    const scrub = document.getElementById('scrub') as HTMLInputElement | null;
    const time = document.getElementById('time');
    if (scrub) {
      scrub.disabled = this.source.kind === 'camera';
      scrub.value = String(dur ? this.ui.time / dur : 0);
    }
    if (time) time.textContent = this.source.kind === 'camera' ? 'LIVE' : `${this.ui.time.toFixed(2)}s / ${dur.toFixed(2)}s`;
    this.refreshAnimatedControls();
  }

  /** Diamonds on the timeline for every keyframe time; click to jump there. */
  updateMarkers(): void {
    const host = document.getElementById('kf-markers');
    if (!host) return;
    clear(host);
    const dur = this.duration;
    if (!dur) return;
    const times = new Map<number, number>();
    for (const keys of Object.values(this.s.keyframes))
      for (const k of keys) if (k.t <= dur + 1e-6) times.set(Math.round(k.t * 1000), (times.get(Math.round(k.t * 1000)) ?? 0) + 1);
    for (const [ms, n] of times) {
      const t = ms / 1000;
      host.append(
        h('button', {
          class: 'kf-marker',
          style: `left:${(t / dur) * 100}%`,
          title: `${t.toFixed(2)}s · ${n} key${n > 1 ? 's' : ''}`,
          onclick: () => void this.seek(t),
        }, '◆'),
      );
    }
  }

  private updateToolbar(): void {
    const play = document.getElementById('play');
    if (play) play.textContent = this.ui.playing || this.source.kind === 'camera' ? '❚❚' : '▶';
    const undo = document.getElementById('undo') as HTMLButtonElement | null;
    const redo = document.getElementById('redo') as HTMLButtonElement | null;
    if (undo) undo.disabled = !this.store.canUndo;
    if (redo) redo.disabled = !this.store.canRedo;
    document.getElementById('compare')?.classList.toggle('on', this.viewer.compare);
    this.updateTimeline();
  }

  toggleCompare(): void {
    this.viewer.compare = !this.viewer.compare;
    this.viewer.requestDraw();
    this.updateToolbar();
  }

  randomize(): void {
    this.ui.presetId = '';
    this.store.replace(randomSettings(this.s));
  }

  private bindGlobal(): void {
    const stage = document.getElementById('stage')!;
    const overlay = document.getElementById('drop')!;
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      depth++;
      overlay.classList.add('show');
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) overlay.classList.remove('show');
    });
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      depth = 0;
      overlay.classList.remove('show');
      const file = e.dataTransfer?.files[0];
      if (!file) return;
      e.preventDefault();
      if (/\.backbrush$/i.test(file.name)) void this.openProject(file);
      else if (file.name.endsWith('.json')) {
        void file.text().then((t) => {
          try {
            this.store.replace(parsePresetFile(t).settings);
            toast('Preset loaded');
          } catch {
            toast('Invalid preset file', 'error');
          }
        });
      } else void this.loadFile(file);
    });
    window.addEventListener('paste', (e) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (file) void this.loadFile(new File([file], 'pasted.png', { type: file.type }));
    });
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' && (e.target as HTMLInputElement).type !== 'range' && (e.target as HTMLInputElement).type !== 'checkbox') return;
      if (tag === 'SELECT' || tag === 'TEXTAREA') return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? this.store.redo() : this.store.undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.store.redo();
      } else if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void this.openFile();
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void this.saveProject();
      } else if (mod && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        void this.exportCurrent();
      } else if (mod) {
        return;
      } else if (e.key === ' ') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.key === 'b') this.toggleCompare();
      else if (e.key === 'f') this.viewer.fit();
      else if (e.key === '1') this.viewer.setZoom(1);
      else if (e.key === '2') this.viewer.setZoom(2);
      else if (e.key === '=' || e.key === '+') this.viewer.setZoom(this.viewer.zoom * 1.25);
      else if (e.key === '-') this.viewer.setZoom(this.viewer.zoom / 1.25);
      else if (e.key === 'r') this.randomize();
      else if (e.key === 'g') this.openGallery();
      else if (e.key === '[' || e.key === ']') {
        const d = e.key === ']' ? 1 : -1;
        this.store.update((s) => (s.pixelSize = Math.max(1, Math.min(16, s.pixelSize + d))), 'structure');
      } else if (e.key === ',' || e.key === '.') {
        const i = ALGORITHMS.findIndex((a) => a.id === this.s.dither.algorithm);
        const next = ALGORITHMS[(i + (e.key === '.' ? 1 : -1) + ALGORITHMS.length) % ALGORITHMS.length];
        this.store.update((s) => (s.dither.algorithm = next.id), 'structure');
      }
    });
    stage.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}

/** Projects are JSON; sniff the header so files that lost their extension still open. */
async function looksLikeProject(file: Blob): Promise<boolean> {
  if (file.type.startsWith('image/') || file.type.startsWith('video/')) return false;
  const head = await file.slice(0, 64).text();
  return /^\s*\{\s*"app"\s*:\s*"backbrush"/.test(head);
}

function progressDialog(
  title: string,
  onCancel: () => void,
): { progress: (d: number, t: number) => void; label: (text: string) => void; close: () => void } {
  const bar = h('div', { class: 'bar-fill' });
  const label = h('div', { class: 'mono' }, 'Preparing…');
  const el = h(
    'div',
    { class: 'modal-backdrop' },
    h(
      'div',
      { class: 'modal' },
      h('h3', {}, title),
      h('div', { class: 'bar' }, bar),
      label,
      h('button', { class: 'btn ghost', onclick: onCancel }, 'Cancel'),
    ),
  );
  document.body.append(el);
  return {
    progress: (d, t) => {
      bar.style.width = `${(d / t) * 100}%`;
      label.textContent = `${d} / ${t}`;
    },
    label: (text) => (label.textContent = text),
    close: () => el.remove(),
  };
}
