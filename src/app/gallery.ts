import { ALGORITHMS, CATEGORY_LABELS, type Category } from '../engine/dither';
import type { App } from './app';
import { arrowNav, h, trapFocus } from './dom';
import { t } from './i18n';

/** CSS size of each tile; the crop inside is shown at true scale (1 dithered px = pixelSize CSS px). */
const TILE_W = 208;
const TILE_H = 136;

/**
 * Overlay that renders every algorithm on a crop of the current view, at true scale,
 * using all other current settings. Click a tile to switch.
 */
export class Gallery {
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

  open(): void {
    this.close();
    const app = this.app;
    const ps = Math.max(1, app.s.pixelSize);
    const full = app.source.grab(ps, app.ui.maxSize);
    if (!full) return;

    // crop around whatever the viewer is centred on, at processing resolution
    const cw = Math.min(full.width, Math.ceil(TILE_W / ps));
    const ch = Math.min(full.height, Math.ceil(TILE_H / ps));
    const { u, v } = app.viewer.viewCenter();
    const x0 = Math.round(Math.min(full.width - cw, Math.max(0, u * full.width - cw / 2)));
    const y0 = Math.round(Math.min(full.height - ch, Math.max(0, v * full.height - ch / 2)));
    const crop = new Uint8ClampedArray(cw * ch * 4);
    for (let y = 0; y < ch; y++) crop.set(full.data.subarray(((y0 + y) * full.width + x0) * 4, ((y0 + y) * full.width + x0 + cw) * 4), y * cw * 4);

    const tiles = new Map<string, HTMLCanvasElement>();
    const sections = (Object.keys(CATEGORY_LABELS) as Category[]).map((cat) =>
      h(
        'section',
        {},
        h('h4', {}, t(CATEGORY_LABELS[cat])),
        h(
          'div',
          { class: 'gallery-grid' },
          ...ALGORITHMS.filter((a) => a.category === cat).map((a) => {
            const canvas = h('canvas', { width: cw, height: ch, style: `width:${cw * ps}px;height:${ch * ps}px` });
            tiles.set(a.id, canvas);
            return h(
              'button',
              {
                class: `tile${a.id === app.s.dither.algorithm ? ' current' : ''}`,
                'aria-current': a.id === app.s.dither.algorithm ? 'true' : undefined,
                title: a.name,
                onclick: () => {
                  app.store.update((s) => (s.dither.algorithm = a.id), 'structure');
                  this.close();
                },
              },
              h('div', { class: 'tile-img', style: `width:${TILE_W}px;height:${TILE_H}px` }, canvas),
              h('span', {}, a.name),
            );
          }),
        ),
      ),
    );

    this.el = h(
      'div',
      { class: 'gallery', onclick: (e: Event) => e.target === this.el && this.close() },
      h(
        'div',
        { class: 'gallery-panel', role: 'dialog', 'aria-label': t('Algorithms') },
        h(
          'header',
          {},
          h('h3', {}, t('Algorithms')),
          h('span', { class: 'hint' }, t('True-scale crop of the current view with your palette, adjustments and effects · Esc to close')),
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
    this.el.querySelector('.tile.current')?.scrollIntoView({ block: 'center' });
    void this.renderTiles(tiles, crop, cw, ch, this.token);
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'g') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  private async renderTiles(tiles: Map<string, HTMLCanvasElement>, data: Uint8ClampedArray, w: number, h: number, token: number): Promise<void> {
    const app = this.app;
    const ft = app.currentFrameTime();
    // current algorithm first, then the rest in display order
    const order = [...tiles.keys()].sort((a, b) => Number(b === app.s.dither.algorithm) - Number(a === app.s.dither.algorithm));
    for (const id of order) {
      if (token !== this.token) return;
      const settings = structuredClone(app.s);
      settings.dither.algorithm = id;
      try {
        const res = await app.renderer.render({ width: w, height: h, data, settings, ...ft });
        if (token !== this.token) return;
        tiles.get(id)!.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(res.data), w, h), 0, 0);
      } catch {
        /* leave tile blank */
      }
    }
  }
}
