import type { App } from './app';
import { arrowNav, h, trapFocus } from './dom';
import { t } from './i18n';
import { BUILTIN_PRESETS, type Preset } from './presets';

/** CSS size of each thumbnail. */
const TILE_W = 240;
const TILE_H = 150;

/**
 * Preset browser: every preset rendered on the current image. The whole frame is
 * fitted into the tile while keeping each preset's pixel size, so dither patterns
 * appear at the same on-screen scale as they will at 100% zoom.
 */
export class PresetGallery {
  private el: HTMLElement | null = null;
  private token = 0;

  constructor(private app: App) {}

  get isOpen(): boolean {
    return this.el !== null;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  close(): void {
    this.token++;
    this.el?.remove();
    this.el = null;
    window.removeEventListener('keydown', this.onKey, true);
    this.release?.();
    this.release = null;
  }

  private release: (() => void) | null = null;

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'p') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  open(): void {
    this.close();
    const app = this.app;
    if (!app.source.width) return;
    const aspect = app.source.width / app.source.height;
    const fitW = aspect >= TILE_W / TILE_H ? TILE_W : Math.round(TILE_H * aspect);
    const fitH = aspect >= TILE_W / TILE_H ? Math.round(TILE_W / aspect) : TILE_H;

    const tiles: { preset: Preset; canvas: HTMLCanvasElement }[] = [];
    const card = (p: Preset) => {
      const canvas = h('canvas', { width: 1, height: 1, style: `width:${fitW}px;height:${fitH}px` });
      tiles.push({ preset: p, canvas });
      return h(
        'button',
        {
          class: `tile${p.id === app.ui.presetId ? ' current' : ''}`,
          'aria-current': p.id === app.ui.presetId ? 'true' : undefined,
          title: p.name,
          onclick: () => {
            app.presets.apply(p.id);
            this.close();
          },
        },
        h('div', { class: 'tile-img', style: `width:${TILE_W}px;height:${TILE_H}px` }, canvas),
        h('span', {}, p.name),
      );
    };

    const sections = [h('section', {}, h('h4', {}, t('Built-in')), h('div', { class: 'gallery-grid wide' }, ...BUILTIN_PRESETS.map(card)))];
    if (app.presets.user.length)
      sections.push(h('section', {}, h('h4', {}, t('Yours')), h('div', { class: 'gallery-grid wide' }, ...app.presets.user.map(card))));

    this.el = h(
      'div',
      { class: 'gallery', onclick: (e: Event) => e.target === this.el && this.close() },
      h(
        'div',
        { class: 'gallery-panel', role: 'dialog', 'aria-label': t('Presets') },
        h(
          'header',
          {},
          h('h3', {}, t('Presets')),
          h('span', { class: 'hint' }, t('Every preset on your image · click to apply · Esc to close')),
          h('button', { class: 'btn icon', title: t('Close'), 'aria-label': t('Close'), onclick: () => this.close() }, '×'),
        ),
        h('div', { class: 'gallery-body' }, ...sections),
      ),
    );
    document.getElementById('workspace')!.append(this.el);
    window.addEventListener('keydown', this.onKey, true);
    const panel = this.el.querySelector<HTMLElement>('.gallery-panel')!;
    arrowNav(panel, '.tile');
    this.release = trapFocus(panel, { initial: panel.querySelector<HTMLElement>('.tile.current') ?? panel.querySelector<HTMLElement>('.tile') });
    void this.render(tiles, fitW, fitH, this.token);
  }

  private async render(tiles: { preset: Preset; canvas: HTMLCanvasElement }[], fitW: number, fitH: number, token: number): Promise<void> {
    const app = this.app;
    const ft = app.currentFrameTime();
    // the pool renders several thumbnails at once
    await Promise.all(
      tiles.map(async ({ preset, canvas }) => {
        const ps = Math.max(1, preset.settings.pixelSize);
        const w = Math.max(8, Math.round(fitW / ps));
        const hgt = Math.max(8, Math.round(fitH / ps));
        const grab = app.source.grabAt(w, hgt);
        if (!grab || token !== this.token) return;
        try {
          const res = await app.renderer.render({ ...grab, settings: preset.settings, ...ft });
          if (token !== this.token) return;
          canvas.width = res.width;
          canvas.height = res.height;
          canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(res.data), res.width, res.height), 0, 0);
        } catch {
          /* leave tile blank */
        }
      }),
    );
  }
}
