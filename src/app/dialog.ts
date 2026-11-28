import { h } from './dom';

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
        { class: 'modal', role: 'dialog', 'aria-label': o.title, onsubmit: (e: Event) => (e.preventDefault(), ok()) },
        h('h3', {}, o.title),
        o.message ? h('p', { class: 'hint' }, o.message) : null,
        input,
        h(
          'div',
          { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn ghost', onclick: () => done(null) }, 'Cancel'),
          h('button', { type: 'submit', class: `btn ${o.danger ? 'danger-fill' : 'accent'}` }, o.confirm ?? 'OK'),
        ),
      ),
    );
    document.body.append(el);
    window.addEventListener('keydown', onKey, true);
    if (input) {
      input.focus();
      input.select();
    } else (el.querySelector('button[type="submit"]') as HTMLButtonElement).focus();
  });
}

export function askText(title: string, value = '', message?: string): Promise<string | null> {
  return open({ title, message, input: { value }, confirm: 'Save' });
}

export async function askConfirm(title: string, message?: string, confirm = 'Delete'): Promise<boolean> {
  return (await open({ title, message, confirm, danger: true })) !== null;
}
