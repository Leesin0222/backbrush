import type { App } from './app';
import { bayer } from './bayer';
import { h } from './dom';
import { t } from './i18n';

interface Step {
  target: () => HTMLElement | null;
  title: string;
  text: string;
}

/**
 * Three-step walkthrough after the welcome page: open a file, choose a look, export.
 * A ring highlights each control and a card from Bayer explains it.
 */
export class Tour {
  private ring: HTMLElement | null = null;
  private card: HTMLElement | null = null;
  private index = 0;
  private readonly steps: Step[] = [
    {
      target: () => document.querySelector<HTMLElement>('#sidebar details[data-id="source"] .section-body .btn'),
      title: 'Open an image or video',
      text: 'Pick a file here, or drop one anywhere on the window. ⌘V pastes an image.',
    },
    {
      target: () => document.querySelector<HTMLElement>('#topbar .presets'),
      title: 'Choose a look',
      text: 'A preset sets the dither, palette and effects at once. ▦ previews every preset on your image.',
    },
    {
      target: () => document.querySelector<HTMLElement>('#topbar .btn.accent'),
      title: 'Export when it looks right',
      text: 'Save a PNG, GIF, video or print plates. The Export section in the sidebar has every format.',
    },
  ];
  private readonly reposition = () => this.place();

  constructor(private app: App) {}

  get active(): boolean {
    return this.card !== null;
  }

  start(): void {
    this.stop();
    this.app.sheet.reveal();
    this.index = 0;
    this.ring = h('div', { class: 'tour-ring', 'aria-hidden': 'true' });
    this.card = h('div', { class: 'tour-card', role: 'dialog', 'aria-live': 'polite' });
    document.body.append(this.ring, this.card);
    window.addEventListener('resize', this.reposition);
    document.addEventListener('scroll', this.reposition, true);
    document.addEventListener('keydown', this.onKey, true);
    this.show();
  }

  stop(): void {
    this.ring?.remove();
    this.card?.remove();
    this.ring = this.card = null;
    window.removeEventListener('resize', this.reposition);
    document.removeEventListener('scroll', this.reposition, true);
    document.removeEventListener('keydown', this.onKey, true);
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    this.stop();
  };

  private show(): void {
    const card = this.card!;
    const step = this.steps[this.index];
    const last = this.index === this.steps.length - 1;
    step.target()?.scrollIntoView({ block: 'nearest' });
    const next = h('button', { class: 'btn accent small', onclick: () => (last ? this.stop() : (this.index++, this.show())) }, last ? t('Start') : t('Next'));
    card.replaceChildren(
      bayer(last ? 'happy' : 'idle', { size: 54, sticker: true }),
      h(
        'div',
        { class: 'tour-body' },
        h('span', { class: 'tour-count' }, `${this.index + 1} / ${this.steps.length}`),
        h('b', {}, t(step.title)),
        h('p', {}, t(step.text)),
        h('div', { class: 'btn-row' }, last ? null : h('button', { class: 'btn ghost small', onclick: () => this.stop() }, t('Skip')), next),
      ),
    );
    card.setAttribute('aria-label', t(step.title));
    this.place();
    next.focus({ preventScroll: true });
  }

  /** Puts the ring on the current control and the card next to it, inside the window. */
  private place(): void {
    if (!this.card || !this.ring) return;
    const target = this.steps[this.index].target();
    if (!target) return this.stop();
    const r = target.getBoundingClientRect();
    const pad = 6;
    Object.assign(this.ring.style, {
      left: `${r.left - pad}px`,
      top: `${r.top - pad}px`,
      width: `${r.width + pad * 2}px`,
      height: `${r.height + pad * 2}px`,
    });
    const c = this.card.getBoundingClientRect();
    const margin = 12;
    const below = r.bottom + pad + margin;
    const top = below + c.height < window.innerHeight - 8 ? below : Math.max(8, r.top - pad - margin - c.height);
    const left = Math.min(window.innerWidth - c.width - 8, Math.max(8, r.left + r.width / 2 - c.width / 2));
    this.card.style.left = `${left}px`;
    this.card.style.top = `${top}px`;
  }
}
