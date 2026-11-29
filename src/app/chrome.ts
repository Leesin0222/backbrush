import type { App } from './app';
import { livelyBayer } from './bayer';
import { clear, h, popupMenu } from './dom';
import { getLang, setLang, t } from './i18n';
import { currentTheme, setTheme } from './theme';
import { BUILTIN_PRESETS } from './presets';

const MOON = 'M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5Z';
const SUN = 'M8 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1';

/** Small line icons for the theme switch (text glyphs like ☀ render tiny in some fonts). */
function themeIcon(theme: 'light' | 'dark'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  // a moon to switch to dark, a sun to switch to light
  path.setAttribute('d', theme === 'light' ? MOON : SUN);
  svg.append(path);
  return svg;
}

/** Top bar, timeline and their live state. */
export class Chrome {
  constructor(private app: App) {}

  buildTopbar(): void {
    const app = this.app;
    const bar = document.getElementById('topbar')!;
    clear(bar);
    const presetSel = h(
      'select',
      { class: 'preset-select', title: t('Presets'), 'aria-label': t('Presets'), onchange: () => app.presets.apply(presetSel.value) },
      h('option', { value: '' }, t('Presets…')),
      h('optgroup', { label: t('Built-in') }, ...BUILTIN_PRESETS.map((p) => h('option', { value: p.id }, p.name))),
      app.presets.user.length
        ? h('optgroup', { label: t('Yours') }, ...app.presets.user.map((p) => h('option', { value: p.id }, p.name)))
        : null,
    );
    presetSel.value = app.ui.presetId;
    const isUser = app.ui.presetId.startsWith('user:');
    bar.append(
      h(
        'h1',
        { class: 'brand' },
        h(
          'button',
          { class: 'brand-btn', title: t('About Backbrush'), 'aria-label': t('About Backbrush'), onclick: () => app.intro.open() },
          livelyBayer({ size: 30, sticker: true, className: 'logo' }),
          h('span', { class: 'brand-name' }, 'BACKBRUSH'),
        ),
      ),
      h(
        'div',
        { class: 'group presets' },
        presetSel,
        h('button', { class: 'btn small icon-btn', title: t('Browse presets (P)'), 'aria-label': t('Browse presets'), onclick: () => app.presetGallery.toggle() }, '▦'),
        h('button', { class: 'btn small hide-narrow', title: t('Save current settings as a preset'), onclick: () => app.presets.save() }, t('Save')),
        h('button', { class: 'btn small ghost hide-narrow', title: t('Copy a link to this look'), onclick: () => app.presets.copyLink() }, t('Copy link')),
        h('button', { class: 'btn small ghost hide-narrow', title: t('Import preset (.json)'), onclick: () => app.presets.importFile() }, t('Import')),
        h('button', { class: 'btn small ghost hide-narrow', title: t('Download preset (.json)'), onclick: () => app.presets.downloadFile() }, t('Download')),
        isUser ? h('button', { class: 'btn small ghost danger hide-narrow', onclick: () => app.presets.remove() }, t('Delete')) : null,
      ),
      h('div', { class: 'spacer' }),
      h(
        'div',
        { class: 'group' },
        h('button', { id: 'undo', class: 'btn small ghost', title: t('Undo (⌘Z)'), 'aria-label': t('Undo'), onclick: () => app.store.undo() }, '↶'),
        h('button', { id: 'redo', class: 'btn small ghost', title: t('Redo (⇧⌘Z)'), 'aria-label': t('Redo'), onclick: () => app.store.redo() }, '↷'),
        h('button', { id: 'compare', class: 'btn small', title: t('Before / after (B)'), onclick: () => app.toggleCompare() }, t('Compare')),
        h('button', { class: 'btn small hide-narrow', title: t('Randomize dither & palette (R)'), onclick: () => app.randomize() }, t('Surprise')),
        h('button', {
          id: 'theme',
          class: 'btn small ghost icon-btn hide-narrow',
          title: currentTheme() === 'light' ? t('Switch to the dark theme') : t('Switch to the light theme'),
          'aria-label': currentTheme() === 'light' ? t('Switch to the dark theme') : t('Switch to the light theme'),
          onclick: () => {
            setTheme(currentTheme() === 'light' ? 'dark' : 'light');
            this.buildTopbar();
          },
        }, themeIcon(currentTheme())),
        h('button', {
          class: 'btn small ghost lang hide-narrow',
          title: t('Language'),
          onclick: () => {
            setLang(getLang() === 'ko' ? 'en' : 'ko');
            app.relocalize();
          },
        }, getLang() === 'ko' ? 'EN' : '한국어'),
        app.pwa.canInstall
          ? h('button', { class: 'btn small ghost hide-narrow', title: t('Install Backbrush as an app (works offline)'), onclick: () => app.pwa.install() }, t('Install app'))
          : null,
        h('button', { class: 'btn small accent', title: t('Export (⌘E)'), onclick: () => app.exports.exportCurrent() }, t('Export')),
        h('button', {
          id: 'more',
          class: 'btn small ghost show-narrow',
          title: t('More'),
          'aria-label': t('More'),
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          onclick: (e: Event) => this.moreMenu(e.currentTarget as HTMLElement, isUser),
        }, '⋯'),
      ),
    );
    this.updateToolbar();
  }

  /** Top-bar actions that don't fit on narrow screens. */
  private moreMenu(anchor: HTMLElement, isUser: boolean): void {
    const app = this.app;
    popupMenu(
      anchor,
      [
        { label: t('Save as preset'), run: () => app.presets.save() },
        { label: t('Copy link'), run: () => app.presets.copyLink() },
        { label: t('Import preset (.json)'), run: () => app.presets.importFile() },
        { label: t('Download preset (.json)'), run: () => app.presets.downloadFile() },
        { label: t('Surprise'), run: () => app.randomize() },
        { label: t('Open…'), run: () => void app.openFile() },
        {
          label: getLang() === 'ko' ? 'English' : '한국어',
          run: () => {
            setLang(getLang() === 'ko' ? 'en' : 'ko');
            app.relocalize();
          },
        },
        {
          label: currentTheme() === 'light' ? t('Switch to the dark theme') : t('Switch to the light theme'),
          run: () => {
            setTheme(currentTheme() === 'light' ? 'dark' : 'light');
            this.buildTopbar();
          },
        },
        { label: t('About Backbrush'), run: () => app.intro.open() },
        { label: t('Show the walkthrough'), run: () => app.tour.start() },
        app.pwa.canInstall ? { label: t('Install app'), run: () => app.pwa.install() } : null,
        isUser ? { label: t('Delete preset'), run: () => app.presets.remove(), danger: true } : null,
      ],
      t('More'),
    );
  }

  buildTimeline(): void {
    const app = this.app;
    const bar = document.getElementById('timeline')!;
    clear(bar);
    bar.append(
      h('button', { id: 'play', class: 'btn icon', title: t('Play / pause (Space)'), 'aria-label': t('Play / pause'), onclick: () => app.togglePlay() }, '▶'),
      h(
        'div',
        { class: 'scrub-wrap' },
        h('div', { id: 'range-shade' }),
        h('input', {
          id: 'scrub',
          type: 'range',
          min: 0,
          max: 1,
          step: 0.001,
          value: '0',
          'aria-label': t('Timeline'),
          oninput: (e: Event) => void app.seek(+(e.target as HTMLInputElement).value * (app.duration || 0)),
        }),
        h('div', { id: 'kf-markers' }),
      ),
      h('span', { id: 'time', class: 'mono' }, '0.00s'),
      h('button', {
        id: 'curves-toggle',
        class: 'btn small ghost',
        title: t('Keyframe curves (K)'),
        'aria-pressed': String(app.curves.open),
        'aria-controls': 'curves',
        onclick: () => app.curves.toggle(),
      }, t('Curves')),
      h('span', { class: 'sep hide-narrow' }),
      h('button', { class: 'btn icon hide-narrow', title: t('Zoom out (-)'), 'aria-label': t('Zoom out'), onclick: () => app.viewer.setZoom(app.viewer.zoom / 1.25) }, '−'),
      h('button', { id: 'zoom-label', class: 'btn small ghost mono', title: t('Fit (F) · 100% (1)'), onclick: () => app.viewer.fit() }, `${Math.round(app.viewer.zoom * 100)}%`),
      h('button', { class: 'btn icon hide-narrow', title: t('Zoom in (+)'), 'aria-label': t('Zoom in'), onclick: () => app.viewer.setZoom(app.viewer.zoom * 1.25) }, '+'),
    );
    this.updateMarkers();
    this.updateTimeline();
  }

  updateTimeline(): void {
    const app = this.app;
    const dur = app.duration;
    const scrub = document.getElementById('scrub') as HTMLInputElement | null;
    const time = document.getElementById('time');
    if (scrub) {
      scrub.disabled = app.source.kind === 'camera';
      scrub.value = String(dur ? app.ui.time / dur : 0);
    }
    if (time) time.textContent = app.source.kind === 'camera' ? t('LIVE') : `${app.ui.time.toFixed(2)}s / ${dur.toFixed(2)}s`;
    app.kf.refreshControls();
    app.curves.draw();
  }

  /** Keyframe diamonds and the export in/out range on the timeline. */
  updateMarkers(): void {
    const app = this.app;
    const host = document.getElementById('kf-markers');
    const shade = document.getElementById('range-shade');
    const dur = app.duration;
    if (shade) {
      const { start, end } = app.exports.span();
      const show = app.source.kind === 'video' && dur > 0 && (start > 0.01 || end < dur - 0.01);
      shade.style.display = show ? 'block' : 'none';
      if (show) {
        shade.style.left = `calc(6px + (100% - 12px) * ${start / dur})`;
        shade.style.width = `calc((100% - 12px) * ${(end - start) / dur})`;
      }
    }
    if (!host) return;
    clear(host);
    if (!dur) return;
    const times = new Map<number, number>();
    for (const keys of Object.values(app.s.keyframes))
      for (const k of keys) if (k.t <= dur + 1e-6) times.set(Math.round(k.t * 1000), (times.get(Math.round(k.t * 1000)) ?? 0) + 1);
    for (const [ms, n] of times) {
      const time = ms / 1000;
      host.append(
        h('button', {
          class: 'kf-marker',
          style: `left:${(time / dur) * 100}%`,
          title: t('{t}s · {n} keys', { t: time.toFixed(2), n }),
          onclick: () => void app.seek(time),
        }, '◆'),
      );
    }
  }

  updateToolbar(): void {
    const app = this.app;
    const play = document.getElementById('play');
    if (play) play.textContent = app.ui.playing || app.source.kind === 'camera' ? '❚❚' : '▶';
    const undo = document.getElementById('undo') as HTMLButtonElement | null;
    const redo = document.getElementById('redo') as HTMLButtonElement | null;
    if (undo) undo.disabled = !app.store.canUndo;
    if (redo) redo.disabled = !app.store.canRedo;
    document.getElementById('compare')?.classList.toggle('on', app.viewer.compare);
    const curves = document.getElementById('curves-toggle');
    curves?.classList.toggle('on', app.curves.open);
    curves?.setAttribute('aria-pressed', String(app.curves.open));
    this.updateTimeline();
  }

  setZoomLabel(z: number): void {
    const el = document.getElementById('zoom-label');
    if (el) el.textContent = `${Math.round(z * 100)}%`;
  }
}
