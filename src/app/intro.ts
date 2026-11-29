import type { App } from './app';
import { livelyBayer } from './bayer';
import { h, trapFocus } from './dom';
import { getLang, t } from './i18n';
import { BUILTIN_PRESETS } from './presets';

const SEEN_KEY = 'backbrush.onboarded';
const LOOKS = ['Riso Zine', 'Newsprint', 'Handheld LCD', 'CMYK Print', 'Amber Terminal', 'Mac Desktop'];
const FEATURES: [string, string][] = [
  ['37 dithers', 'Error diffusion, ordered, halftone, CMYK and ASCII, all previewed on your own image.'],
  ['Video and webcam', 'Frame-exact video exports with the original audio, or a live camera.'],
  ['Keyframes', 'Animate any slider and shape the motion in the curve editor.'],
  ['Masks', 'Brush, magic wand or brightness range to choose where the dither goes.'],
  ['Print plates', 'One plate per ink for Risograph and screen printing.'],
  ['Private and offline', 'Nothing is uploaded. Install it and it works without a connection.'],
];

export function onboarded(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return true;
  }
}

function markOnboarded(): void {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* private mode: it shows again next time */
  }
}

/**
 * The welcome page shown over the app on a first visit (and from the logo):
 * Bayer, what Backbrush does, and the sample rendered live in a few looks.
 */
export class Intro {
  private el: HTMLElement | null = null;
  private release: (() => void) | null = null;
  private tiles: { name: string; canvas: HTMLCanvasElement }[] = [];
  private hero: HTMLCanvasElement | null = null;

  constructor(private app: App) {}

  get isOpen(): boolean {
    return this.el !== null;
  }

  open(): void {
    if (this.el) return;
    const app = this.app;
    this.hero = h('canvas', { class: 'intro-hero-art', 'aria-hidden': 'true' });
    this.tiles = LOOKS.map((name) => ({ name, canvas: h('canvas', { 'aria-hidden': 'true' }) }));
    const enter = (then?: () => void) => {
      this.close();
      then?.();
    };
    const start = h('button', { class: 'btn accent big', onclick: () => enter(() => app.tour.start()) }, t('Get started'));
    const panel = h(
      'div',
      { class: 'intro-inner' },
      h(
        'header',
        { class: 'intro-top' },
        h('div', { class: 'brand' }, livelyBayer({ size: 30, sticker: true, className: 'logo' }), h('span', { class: 'brand-name' }, 'BACKBRUSH')),
        h('button', { class: 'btn small ghost', onclick: () => enter() }, t('Open the studio')),
      ),
      h(
        'section',
        { class: 'intro-hero' },
        h(
          'div',
          { class: 'intro-copy' },
          h('h2', { id: 'intro-title' }, t('A retro dithering studio')),
          h('p', { class: 'lead' }, t('Turn images, video and your webcam into 1-bit prints, halftones and old screens. It runs in your browser, and your files stay on your device.')),
          h(
            'div',
            { class: 'intro-actions' },
            start,
            h('button', { class: 'btn big', onclick: () => enter(() => void app.openFile()) }, t('Open an image…')),
          ),
        ),
        h('div', { class: 'intro-art' }, this.hero, livelyBayer({ size: 190, sticker: true, className: 'intro-bayer' })),
      ),
      h('h3', { class: 'intro-label' }, t('One image, many looks · click one to start with it')),
      h(
        'div',
        { class: 'intro-looks' },
        ...this.tiles.map(({ name, canvas }) =>
          h(
            'button',
            {
              class: 'intro-look',
              onclick: () =>
                enter(() => {
                  const p = BUILTIN_PRESETS.find((x) => x.name === name);
                  if (p) app.presets.apply(p.id);
                }),
            },
            canvas,
            h('span', {}, name),
          ),
        ),
      ),
      h(
        'div',
        { class: 'intro-features' },
        ...FEATURES.map(([title, text]) => h('div', { class: 'intro-feature' }, h('b', {}, t(title)), h('p', {}, t(text)))),
      ),
      h(
        'footer',
        { class: 'intro-foot' },
        h('span', {}, t('Made with Bayer the hedgehog. A hedgehog’s back is a brush.')),
        h('a', { href: 'https://github.com/Leesin0222/backbrush', target: '_blank', rel: 'noopener' }, 'GitHub'),
      ),
    );
    this.el = h('div', { id: 'intro', role: 'dialog', 'aria-labelledby': 'intro-title', lang: getLang() }, panel);
    document.body.append(this.el);
    this.release = trapFocus(this.el, { onEscape: () => enter(), initial: start });
    void this.renderLooks();
  }

  close(): void {
    if (!this.el) return;
    markOnboarded();
    this.el.remove();
    this.el = null;
    this.release?.();
    this.release = null;
  }

  /** Renders the sample in each look; called again once the source has loaded. */
  async renderLooks(): Promise<void> {
    const app = this.app;
    if (!this.el || !app.source.width) return;
    const ft = app.currentFrameTime();
    const draw = async (canvas: HTMLCanvasElement, name: string, w: number, hgt: number) => {
      const p = BUILTIN_PRESETS.find((x) => x.name === name);
      if (!p) return;
      const ps = Math.max(1, p.settings.pixelSize);
      const grab = app.source.grabAt(Math.max(8, Math.round(w / ps)), Math.max(8, Math.round(hgt / ps)));
      if (!grab) return;
      try {
        const res = await app.renderer.render({ ...grab, settings: p.settings, ...ft });
        canvas.width = res.width;
        canvas.height = res.height;
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(res.data), res.width, res.height), 0, 0);
      } catch {
        /* leave it blank */
      }
    };
    const aspect = app.source.width / app.source.height;
    const tasks = this.tiles.map(({ name, canvas }) => draw(canvas, name, 360, Math.round(360 / aspect)));
    if (this.hero) tasks.push(draw(this.hero, 'Riso Zine', 720, Math.round(720 / aspect)));
    await Promise.all(tasks);
  }
}
