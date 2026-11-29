import { bayer } from './bayer';
import { h, trapFocus } from './dom';
import { t } from './i18n';

interface DialogOpts {
  title: string;
  message?: string;
  input?: { value: string; placeholder?: string };
  confirm?: string;
  danger?: boolean;
}

/** Small modal used instead of prompt()/confirm(). Resolves null on cancel. */
function open(o: DialogOpts): Promise<string | null> {
  return new Promise((resolve) => {
    const input = o.input ? h('input', { type: 'text', class: 'text-input', value: o.input.value, placeholder: o.input.placeholder ?? '' }) : null;
    const done = (v: string | null) => {
      el.remove();
      window.removeEventListener('keydown', onKey, true);
      release();
      resolve(v);
    };
    const ok = () => done(input ? input.value.trim() || null : 'ok');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        done(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        ok();
      }
    };
    const el = h(
      'div',
      { class: 'modal-backdrop', onmousedown: (e: Event) => e.target === el && done(null) },
      h(
        'form',
        { class: 'modal', role: o.danger ? 'alertdialog' : 'dialog', 'aria-labelledby': 'modal-title', onsubmit: (e: Event) => (e.preventDefault(), ok()) },
        h('h3', { id: 'modal-title' }, o.title),
        o.message ? h('p', { class: 'hint' }, o.message) : null,
        input,
        h(
          'div',
          { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn ghost', onclick: () => done(null) }, t('Cancel')),
          h('button', { type: 'submit', class: `btn ${o.danger ? 'danger-fill' : 'accent'}` }, t(o.confirm ?? 'OK')),
        ),
      ),
    );
    document.body.append(el);
    window.addEventListener('keydown', onKey, true);
    const release = trapFocus(el.querySelector('.modal')!, { initial: input ?? el.querySelector<HTMLElement>('button[type="submit"]') });
    input?.select();
  });
}

export function askText(title: string, value = '', message?: string): Promise<string | null> {
  return open({ title: t(title), message: message && t(message), input: { value }, confirm: 'Save' });
}

export async function askConfirm(title: string, message?: string, confirm = 'Delete'): Promise<boolean> {
  return (await open({ title, message: message && t(message), confirm, danger: true })) !== null;
}

export interface ProgressDialog {
  progress: (done: number, total: number) => void;
  label: (text: string) => void;
  close: () => void;
}

/** Modal progress bar with a Cancel button. */
export function progressDialog(title: string, onCancel: () => void): ProgressDialog {
  const bar = h('div', { class: 'bar-fill' });
  const label = h('div', { class: 'mono' }, t('Preparing…'));
  const el = h(
    'div',
    { class: 'modal-backdrop' },
    h(
      'div',
      { class: 'modal progress', role: 'dialog', 'aria-label': title },
      bayer('ball', { size: 84, sticker: true, className: 'rolling' }),
      h('h3', {}, title),
      h('div', { class: 'bar', role: 'progressbar', 'aria-label': title, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, bar),
      h('div', { 'aria-live': 'polite' }, label),
      h('button', { class: 'btn ghost', onclick: onCancel }, t('Cancel')),
    ),
  );
  document.body.append(el);
  const release = trapFocus(el.querySelector('.modal')!, { onEscape: onCancel });
  return {
    progress: (d, total) => {
      bar.style.width = `${(d / total) * 100}%`;
      bar.parentElement!.setAttribute('aria-valuenow', String(Math.round((d / total) * 100)));
      label.textContent = `${d} / ${total}`;
    },
    label: (text) => (label.textContent = text),
    close: () => {
      el.remove();
      release();
    },
  };
}

/** Shows a read-only value (e.g. a share link) with a Copy button. */
export function showCopyDialog(title: string, value: string, message?: string): void {
  const input = h('input', { type: 'text', class: 'text-input', value, readOnly: true, 'aria-label': title });
  const close = () => {
    el.remove();
    release();
  };
  const el = h(
    'div',
    { class: 'modal-backdrop', onmousedown: (e: Event) => e.target === el && close() },
    h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-label': title },
      h('h3', {}, title),
      message ? h('p', { class: 'hint' }, message) : null,
      input,
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn ghost', onclick: close }, t('Close')),
        h('button', {
          class: 'btn accent',
          onclick: async () => {
            input.select();
            try {
              await navigator.clipboard.writeText(value);
            } catch {
              document.execCommand('copy');
            }
            close();
          },
        }, t('Copy')),
      ),
    ),
  );
  document.body.append(el);
  const release = trapFocus(el.querySelector('.modal')!, { onEscape: close, initial: input });
  input.select();
}

/** "Your file is ready" with a Share button, for when the original tap has expired. */
export function shareDialog(file: File): void {
  const close = () => {
    el.remove();
    release();
  };
  const el = h(
    'div',
    { class: 'modal-backdrop', onmousedown: (e: Event) => e.target === el && close() },
    h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-label': t('Ready to share') },
      h('h3', {}, t('Ready to share')),
      h('p', { class: 'hint' }, file.name),
      h(
        'div',
        { class: 'btn-row' },
        h('button', {
          class: 'btn ghost',
          onclick: () => {
            const url = URL.createObjectURL(file);
            const a = h('a', { href: url, download: file.name });
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
            close();
          },
        }, t('Download')),
        h('button', {
          class: 'btn accent',
          onclick: async () => {
            close();
            try {
              await navigator.share({ files: [file], title: 'Backbrush' });
            } catch {
              /* dismissed */
            }
          },
        }, t('Share')),
      ),
    ),
  );
  document.body.append(el);
  const release = trapFocus(el.querySelector('.modal')!, { onEscape: close, initial: el.querySelector<HTMLElement>('.btn.accent') });
}
