import { t } from './i18n';

export type SheetState = 'min' | 'peek' | 'full';

const NARROW = '(max-width: 760px)';

/**
 * On narrow screens the sidebar becomes a bottom sheet with three heights.
 * Tap the handle to step between them or drag it to any height; it snaps on release.
 */
export class BottomSheet {
  state: SheetState = 'peek';
  private readonly handle: HTMLButtonElement;
  private readonly layout = document.getElementById('layout')!;
  private readonly query = window.matchMedia(NARROW);

  constructor() {
    this.handle = document.getElementById('sheet-handle') as HTMLButtonElement;
    this.bind();
    this.set('peek');
  }

  get narrow(): boolean {
    return this.query.matches;
  }

  /** Heights in px for each state (the handle itself is extra). */
  private heights(): Record<SheetState, number> {
    const room = this.layout.clientHeight - 28;
    return { min: 0, peek: Math.round(room * 0.45), full: Math.round(room - Math.min(160, room * 0.3)) };
  }

  set(state: SheetState): void {
    this.state = state;
    this.layout.dataset.sheet = state;
    this.layout.style.removeProperty('--sheet-h');
    this.handle.setAttribute('aria-expanded', String(state !== 'min'));
    this.localize();
  }

  localize(): void {
    const next = { min: t('Show settings'), peek: t('Expand settings'), full: t('Collapse settings') }[this.state];
    this.handle.setAttribute('aria-label', next);
    this.handle.title = next;
  }

  /** Opens the sheet enough to show its content (e.g. when a section is opened). */
  reveal(): void {
    if (this.narrow && this.state === 'min') this.set('peek');
  }

  private step(): void {
    this.set(this.state === 'min' ? 'peek' : this.state === 'peek' ? 'full' : 'peek');
  }

  private bind(): void {
    let drag: { y: number; h: number; moved: boolean } | null = null;
    this.handle.addEventListener('pointerdown', (e) => {
      if (!this.narrow) return;
      this.handle.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, h: this.heights()[this.state], moved: false };
    });
    this.handle.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dy = drag.y - e.clientY;
      if (Math.abs(dy) > 6) drag.moved = true;
      if (!drag.moved) return;
      const max = this.heights().full;
      this.layout.dataset.sheet = 'drag';
      this.layout.style.setProperty('--sheet-h', `${Math.max(0, Math.min(max, drag.h + dy))}px`);
    });
    const end = (e: PointerEvent) => {
      if (!drag) return;
      const moved = drag.moved;
      const h = drag.h + (drag.y - e.clientY);
      drag = null;
      if (!moved) return; // a tap: handled by click
      const hs = this.heights();
      const nearest = (Object.keys(hs) as SheetState[]).reduce((a, b) => (Math.abs(hs[b] - h) < Math.abs(hs[a] - h) ? b : a));
      this.set(nearest);
      this.suppressClick = true;
    };
    this.handle.addEventListener('pointerup', end);
    this.handle.addEventListener('pointercancel', end);
    this.handle.addEventListener('click', () => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      this.step();
    });
    this.handle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') this.set(this.state === 'min' ? 'peek' : 'full');
      else if (e.key === 'ArrowDown') this.set(this.state === 'full' ? 'peek' : 'min');
      else return;
      e.preventDefault();
    });
  }

  private suppressClick = false;
}
