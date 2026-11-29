import { BUILTIN_PALETTES, gradientPalette, lospecSlug, parsePalette } from '../engine/palette';
import type { App } from './app';
import { arrowNav, h, trapFocus } from './dom';
import { t } from './i18n';

/**
 * Palette library modal: browse built-ins with swatches, build gradients, paste
 * hex codes, or pull a palette from Lospec by name or URL.
 */
export class PaletteLibrary {
  private el: HTMLElement | null = null;

  constructor(private app: App) {}

  close(): void {
    this.el?.remove();
    this.el = null;
    window.removeEventListener('keydown', this.onKey, true);
    this.release?.();
    this.release = null;
  }

  private release: (() => void) | null = null;

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      this.close();
    }
  };

  private apply(colors: string[], name: string): void {
    if (!colors.length) return;
    this.app.store.update((s) => {
      s.palette.colors = colors.slice(0, 256);
      s.palette.name = name;
    }, 'structure');
  }

  private swatchStrip(colors: string[]): HTMLElement {
    return h('div', { class: 'strip' }, ...colors.map((c) => h('span', { style: `background:${c}` })));
  }

  open(): void {
    this.close();
    const current = this.app.s.palette.colors.join();

    // built-ins
    const grid = h(
      'div',
      { class: 'pal-grid' },
      ...BUILTIN_PALETTES.map((p) =>
        h(
          'button',
          {
            class: `pal-card${p.colors.join() === current ? ' current' : ''}`,
            'aria-current': p.colors.join() === current ? 'true' : undefined,
            title: p.name,
            onclick: () => {
              this.apply([...p.colors], p.name);
              this.close();
            },
          },
          this.swatchStrip(p.colors),
          h('span', {}, `${p.name} · ${p.colors.length}`),
        ),
      ),
    );

    // gradient generator
    const stops = [h('input', { type: 'color', value: '#14102a' }), h('input', { type: 'color', value: '#e8457c' }), h('input', { type: 'color', value: '#fff4d6' })];
    const useMid = h('input', { type: 'checkbox', checked: true });
    const steps = h('input', { type: 'range', min: 2, max: 16, step: 1, value: '5', 'aria-label': t('Steps') });
    const stepsVal = h('span', { class: 'mono' }, '5');
    const preview = h('div', { class: 'strip big' });
    const gradColors = () => gradientPalette(useMid.checked ? stops.map((s) => s.value) : [stops[0].value, stops[2].value], +steps.value);
    const redraw = () => {
      stepsVal.textContent = steps.value;
      stops[1].disabled = !useMid.checked;
      preview.replaceChildren(...gradColors().map((c) => h('span', { style: `background:${c}` })));
    };
    [...stops, useMid, steps].forEach((el) => el.addEventListener('input', redraw));
    redraw();

    // paste
    const paste = h('textarea', { class: 'text-input', rows: 3, placeholder: '#1a1c2c, #5d275d, #b13e53 …', spellcheck: false });
    paste.addEventListener('keydown', (e) => e.stopPropagation());

    // lospec
    const slug = h('input', { type: 'text', class: 'text-input', placeholder: t('e.g. sweetie-16 or a lospec.com palette URL'), spellcheck: false });
    slug.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') void fetchLospec();
    });
    const status = h('p', { class: 'hint' });
    const fetchLospec = async () => {
      const s = lospecSlug(slug.value);
      if (!s) return (status.textContent = t('Enter a palette name like “sweetie-16”.'));
      status.textContent = t('Loading…');
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(`https://lospec.com/palette-list/${s}.json`, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { name?: string; colors?: string[] };
        const colors = (data.colors ?? []).filter((c) => /^[0-9a-f]{6}$/i.test(c)).map((c) => '#' + c.toLowerCase());
        if (!colors.length) throw new Error('empty');
        this.apply(colors, data.name ?? s);
        this.close();
      } catch {
        status.textContent = t('Couldn’t load that palette from Lospec. Check the name, or copy its hex codes and paste them above.');
      }
    };

    const section = (title: string, ...children: (HTMLElement | null)[]) => h('section', {}, h('h4', {}, t(title)), ...children);
    this.el = h(
      'div',
      { class: 'gallery', onclick: (e: Event) => e.target === this.el && this.close() },
      h(
        'div',
        { class: 'gallery-panel pal-panel', role: 'dialog', 'aria-label': t('Palette library') },
        h(
          'header',
          {},
          h('h3', {}, t('Palette library')),
          h('span', { class: 'hint' }, t('Click a palette to use it · Esc to close')),
          h('button', { class: 'btn icon', title: t('Close'), 'aria-label': t('Close'), onclick: () => this.close() }, '×'),
        ),
        h(
          'div',
          { class: 'gallery-body' },
          section('Built-in', grid),
          section(
            'Gradient',
            h(
              'div',
              { class: 'grad-row' },
              stops[0],
              h('label', { class: 'mid' }, useMid, stops[1]),
              stops[2],
              h('label', { class: 'steps' }, t('Steps'), steps, stepsVal),
              h('button', { class: 'btn accent small', onclick: () => (this.apply(gradColors(), t('Gradient')), this.close()) }, t('Use gradient')),
            ),
            preview,
          ),
          section(
            'Paste hex codes',
            paste,
            h('button', {
              class: 'btn small',
              onclick: () => {
                const colors = parsePalette(paste.value);
                if (!colors.length) return (paste.placeholder = t('No colors found. Paste codes like #ff0044'));
                this.apply(colors, t('Pasted'));
                this.close();
              },
            }, t('Use these colors')),
          ),
          section(
            'From Lospec',
            h('div', { class: 'grad-row' }, slug, h('button', { class: 'btn small', onclick: () => void fetchLospec() }, t('Import'))),
            status,
          ),
        ),
      ),
    );
    document.getElementById('workspace')!.append(this.el);
    window.addEventListener('keydown', this.onKey, true);
    const panel = this.el.querySelector<HTMLElement>('.gallery-panel')!;
    arrowNav(grid, '.pal-card');
    this.release = trapFocus(panel, { initial: grid.querySelector<HTMLElement>('.pal-card.current') ?? grid.querySelector<HTMLElement>('.pal-card') });
  }
}
