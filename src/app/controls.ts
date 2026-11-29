import type { ParamDef, ParamValue } from '../engine/params';
import { h } from './dom';
import { t } from './i18n';

function decimals(step: number): number {
  if (step >= 1) return 0;
  return Math.min(3, Math.ceil(-Math.log10(step)));
}

export type KeyState = 'none' | 'track' | 'key';

/** Keyframe hooks for a slider. */
export interface KeyframeHooks {
  state: KeyState;
  /** Diamond button: add / remove a key at the current time. */
  toggle: () => void;
  /** Receives live updates while the playhead moves: (animated value, is there a key here). */
  bind: (update: (v: number, atKey: boolean) => void) => void;
}

export interface RangeOpts {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  def?: number;
  unit?: string;
  hint?: string;
  onInput: (v: number) => void;
  kf?: KeyframeHooks;
}

/**
 * Labelled slider. Double-click the label to reset; click the value to type a
 * number in place. With `kf`, a ◆ button keyframes the parameter.
 */
export function rangeRow(o: RangeOpts): HTMLElement {
  const dec = decimals(o.step);
  const fmt = (v: number) => v.toFixed(dec) + (o.unit ?? '');
  const val = h('button', { class: 'val', type: 'button', title: t('Click to type a value') }, fmt(o.value));
  const input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: String(o.value), 'aria-label': o.label });
  let diamond: HTMLButtonElement | null = null;
  const setDiamond = (st: KeyState) => {
    if (!diamond) return;
    diamond.className = `kf ${st}`;
    diamond.textContent = st === 'key' ? '◆' : '◇';
    diamond.title = t(st === 'key' ? 'Remove keyframe here' : st === 'track' ? 'Add keyframe here' : 'Animate: add a keyframe at the playhead');
  };
  const show = (v: number) => {
    input.value = String(v);
    val.textContent = fmt(v);
  };
  const set = (v: number) => {
    const c = Math.min(o.max, Math.max(o.min, v));
    show(c);
    o.onInput(c);
    if (o.kf && o.kf.state !== 'none') setDiamond('key');
  };
  input.addEventListener('input', () => set(parseFloat(input.value)));
  val.addEventListener('click', () => {
    const edit = h('input', { type: 'number', class: 'num-input', step: o.step, min: o.min, max: o.max, value: input.value });
    let closed = false;
    const close = (commit: boolean) => {
      if (closed) return;
      closed = true;
      if (commit && edit.value.trim() !== '' && Number.isFinite(+edit.value)) set(+edit.value);
      edit.replaceWith(val);
    };
    edit.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') close(true);
      else if (e.key === 'Escape') close(false);
    });
    edit.addEventListener('blur', () => close(true));
    val.replaceWith(edit);
    edit.focus();
    edit.select();
  });
  const label = h('span', { class: 'label', title: o.hint ? t(o.hint) : o.def !== undefined ? t('Double-click to reset') : '' }, t(o.label));
  if (o.def !== undefined) label.addEventListener('dblclick', () => set(o.def!));
  if (o.kf) {
    diamond = h('button', { type: 'button', onclick: () => o.kf!.toggle() });
    setDiamond(o.kf.state);
    o.kf.bind((v, atKey) => {
      if (document.activeElement !== input) show(Math.min(o.max, Math.max(o.min, v)));
      setDiamond(atKey ? 'key' : 'track');
    });
  }
  return h(
    'div',
    { class: `row range${o.kf && o.kf.state !== 'none' ? ' animated' : ''}` },
    h('div', { class: 'row-head' }, label, h('span', { class: 'row-tools' }, diamond, val)),
    input,
  );
}

export function selectRow(
  label: string,
  value: string,
  options: { value: string; label: string; group?: string; disabled?: boolean }[],
  onChange: (v: string) => void,
  ariaLabel?: string,
): HTMLElement {
  const sel = h('select', { onchange: () => onChange(sel.value), 'aria-label': ariaLabel });
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const o of options) {
    const opt = h('option', { value: o.value, disabled: o.disabled }, t(o.label) + (o.disabled ? ` (${t('not supported here')})` : ''));
    if (o.group) {
      let g = groups.get(o.group);
      if (!g) {
        g = h('optgroup', { label: t(o.group) });
        groups.set(o.group, g);
        sel.append(g);
      }
      g.append(opt);
    } else sel.append(opt);
  }
  sel.value = value;
  return h('label', { class: 'row select' }, h('span', { class: 'label' }, t(label)), sel);
}

export function toggleRow(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox', checked: value, onchange: () => onChange(input.checked) });
  return h('label', { class: 'row toggle' }, h('span', { class: 'label' }, t(label)), input, h('span', { class: 'switch' }));
}

export function colorRow(label: string, value: string, onChange: (v: string) => void): HTMLElement {
  const input = h('input', { type: 'color', value, oninput: () => onChange(input.value) });
  return h('label', { class: 'row color' }, h('span', { class: 'label' }, t(label)), input);
}

/** Single-line text input; `onChange` fires as the user types (debounced). */
export function textRow(label: string, value: string, maxLength: number, onChange: (v: string) => void): HTMLElement {
  let timer = 0;
  const input = h('input', {
    type: 'text',
    class: 'text-input',
    value,
    maxLength,
    spellcheck: false,
    oninput: () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => onChange(input.value), 250);
    },
  });
  input.addEventListener('keydown', (e) => e.stopPropagation());
  return h('label', { class: 'row text' }, h('span', { class: 'label' }, t(label)), input);
}

export function segmented(value: string, options: [string, string][], onChange: (v: string) => void): HTMLElement {
  const wrap = h('div', { class: 'segmented' });
  for (const [v, l] of options) {
    wrap.append(
      h('button', {
        type: 'button',
        class: v === value ? 'on' : '',
        'aria-pressed': String(v === value),
        onclick: () => {
          wrap.querySelectorAll('button').forEach((b) => {
            b.classList.toggle('on', b.dataset.v === v);
            b.setAttribute('aria-pressed', String(b.dataset.v === v));
          });
          onChange(v);
        },
        'data-v': v,
      }, t(l)),
    );
  }
  return wrap;
}

/** Builds the right control for a ParamDef. */
export function paramControl(
  def: ParamDef,
  value: ParamValue | undefined,
  onChange: (v: ParamValue) => void,
  kf?: KeyframeHooks,
): HTMLElement {
  switch (def.type) {
    case 'range':
      return rangeRow({
        kf,
        label: def.label,
        value: typeof value === 'number' ? value : def.default,
        min: def.min,
        max: def.max,
        step: def.step,
        def: def.default,
        unit: def.unit,
        hint: def.hint,
        onInput: onChange,
      });
    case 'select':
      return selectRow(def.label, typeof value === 'string' ? value : def.default, def.options, onChange);
    case 'toggle':
      return toggleRow(def.label, typeof value === 'boolean' ? value : def.default, onChange);
    case 'color':
      return colorRow(def.label, typeof value === 'string' ? value : def.default, onChange);
    case 'text':
      return textRow(def.label, typeof value === 'string' ? value : def.default, def.maxLength, onChange);
  }
}
