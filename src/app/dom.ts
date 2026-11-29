import type { Pose } from '../brand/mascot';
import { bayer } from './bayer';

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> & { class?: string; style?: string };

/** Tiny hyperscript helper: h('button', { class: 'x', onclick }, 'Label'). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2), v as EventListener);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (k === 'style') {
      el.setAttribute('style', String(v));
    } else if (k in el && typeof v !== 'string') {
      (el as unknown as Record<string, unknown>)[k] = v;
    } else {
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'object' ? c : String(c));
  }
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    // Firefox only fires `change` on file inputs attached to the document, and Safari
    // won't open the picker for display:none inputs, so park it off-screen instead
    const input = h('input', { type: 'file', accept, multiple, style: 'position:fixed;left:-9999px;top:0;opacity:0', tabindex: -1, 'aria-hidden': 'true' });
    let settled = false;
    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done([...(input.files ?? [])]));
    // Firefox can fire `cancel` right before files arrive programmatically (automation,
    // some extensions), so give a late `change` a moment before treating it as cancelled
    input.addEventListener('cancel', () => setTimeout(() => done([...(input.files ?? [])]), 1000));
    document.body.append(input);
    input.click();
  });
}

let toastTimer = 0;
/** Short message at the bottom. `pose` adds a small Bayer (e.g. 'happy' when an export is done). */
export function toast(msg: string, kind: 'info' | 'error' = 'info', pose?: Pose): void {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
    document.body.append(el);
  }
  el.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  el.replaceChildren(...(pose ? [bayer(pose, { size: 40, className: pose === 'happy' ? 'hop' : undefined })] : []), h('span', {}, msg));
  // no 'info' class: it would pick up the sidebar's .info box styles
  el.className = `show${kind === 'error' ? ' error' : ''}${pose ? ' with-bayer' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el!.className = ''), kind === 'error' ? 5000 : pose ? 3600 : 2600);
}

export function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '') || 'backbrush';
}

export type MenuItem = { label: string; run: () => void; danger?: boolean } | null;

let closeOpenMenu: (() => void) | null = null;

/**
 * Pop-up menu under `anchor`. Arrow keys, Home and End move between items,
 * Esc closes it and returns focus to the anchor.
 */
export function popupMenu(anchor: HTMLElement, items: MenuItem[], label: string): void {
  if (closeOpenMenu) {
    closeOpenMenu();
    return;
  }
  const buttons = items
    .filter((i): i is NonNullable<MenuItem> => !!i)
    .map((i) =>
      h('button', {
        class: `menu-item${i.danger ? ' danger' : ''}`,
        role: 'menuitem',
        tabindex: '-1',
        onclick: () => {
          close(false);
          i.run();
        },
      }, i.label),
    );
  const menu = h('div', { class: 'menu', role: 'menu', 'aria-label': label }, ...buttons);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${Math.round(r.bottom + 4)}px`;
  menu.style.right = `${Math.max(4, Math.round(window.innerWidth - r.right))}px`;
  const focusAt = (i: number) => buttons[(i + buttons.length) % buttons.length]?.focus();
  const onKey = (e: KeyboardEvent) => {
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') focusAt(at + 1);
    else if (e.key === 'ArrowUp') focusAt(at - 1);
    else if (e.key === 'Home') focusAt(0);
    else if (e.key === 'End') focusAt(buttons.length - 1);
    else if (e.key === 'Escape') close(true);
    else if (e.key === 'Tab') close(false);
    else return;
    if (e.key !== 'Tab') e.preventDefault();
    e.stopPropagation();
  };
  const onOutside = (e: PointerEvent) => {
    if (!menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close(false);
  };
  function close(refocus: boolean): void {
    menu.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    anchor.setAttribute('aria-expanded', 'false');
    closeOpenMenu = null;
    if (refocus) anchor.focus();
  }
  menu.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onOutside, true);
  anchor.setAttribute('aria-expanded', 'true');
  closeOpenMenu = () => close(false);
  document.body.append(menu);
  focusAt(0);
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps keyboard focus inside a modal panel until the returned function is called,
 * which also puts focus back where it was before the panel opened.
 */
export function trapFocus(panel: HTMLElement, o: { onEscape?: () => void; initial?: HTMLElement | null } = {}): () => void {
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  panel.setAttribute('aria-modal', 'true');
  if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1;
  const items = () => [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && o.onEscape) {
      e.preventDefault();
      e.stopPropagation();
      o.onEscape();
      return;
    }
    if (e.key !== 'Tab') return;
    // move focus ourselves: Safari skips buttons on Tab by default, which would
    // otherwise send focus out of a dialog made of buttons
    e.preventDefault();
    const list = items();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? (e.shiftKey ? list.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + list.length) % list.length;
    list[next].focus();
  };
  // focus that lands outside (e.g. a click on the page behind) is pulled back in
  const onFocusIn = (e: FocusEvent) => {
    if (panel.isConnected && !panel.contains(e.target as Node)) (items()[0] ?? panel).focus({ preventScroll: true });
  };
  panel.addEventListener('keydown', onKey);
  document.addEventListener('focusin', onFocusIn);
  (o.initial ?? items()[0] ?? panel).focus({ preventScroll: true });
  return () => {
    panel.removeEventListener('keydown', onKey);
    document.removeEventListener('focusin', onFocusIn);
    if (before?.isConnected) before.focus({ preventScroll: true });
  };
}

/** Arrow keys move focus to the nearest item in that direction (for tile grids). */
export function arrowNav(root: HTMLElement, selector: string): void {
  root.addEventListener('keydown', (e) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const from = document.activeElement as HTMLElement | null;
    if (!dir || !from?.matches(selector) || !root.contains(from)) return;
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    let best: HTMLElement | null = null;
    let bestScore = Infinity;
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
      if (el === from) continue;
      const b = el.getBoundingClientRect();
      const dx = b.left + b.width / 2 - ax;
      const dy = b.top + b.height / 2 - ay;
      const along = dx * dir[0] + dy * dir[1];
      if (along <= 1) continue;
      const across = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0]);
      const score = along + across * 3;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (!best) return;
    e.preventDefault();
    best.focus();
    best.scrollIntoView({ block: 'nearest' });
  });
}
