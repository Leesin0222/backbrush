import type { ParamDef, ParamValue } from '../engine/params';
import { h } from './dom';

function decimals(step: number): number {
  if (step >= 1) return 0;
  return Math.min(3, Math.ceil(-Math.log10(step)));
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
}

/** Labelled slider. Double-click the label to reset; click the value to type a number. */
export function rangeRow(o: RangeOpts): HTMLElement {
  const dec = decimals(o.step);
  const fmt = (v: number) => v.toFixed(dec) + (o.unit ?? '');
  const val = h('button', { class: 'val', type: 'button', title: 'Click to type a value' }, fmt(o.value));
  const input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: String(o.value) });
  const set = (v: number) => {
    const c = Math.min(o.max, Math.max(o.min, v));
    input.value = String(c);
    val.textContent = fmt(c);
    o.onInput(c);
  };
  input.addEventListener('input', () => set(parseFloat(input.value)));
  val.addEventListener('click', () => {
    const typed = prompt(o.label, String(parseFloat(input.value)));
    if (typed !== null && typed.trim() !== '' && Number.isFinite(+typed)) set(+typed);
  });
  const label = h('span', { class: 'label', title: o.hint ?? (o.def !== undefined ? 'Double-click to reset' : '') }, o.label);
  if (o.def !== undefined) label.addEventListener('dblclick', () => set(o.def!));
  return h('div', { class: 'row range' }, h('div', { class: 'row-head' }, label, val), input);
}

export function selectRow(
  label: string,
  value: string,
  options: { value: string; label: string; group?: string }[],
  onChange: (v: string) => void,
): HTMLElement {
  const sel = h('select', { onchange: () => onChange(sel.value) });
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const o of options) {
    const opt = h('option', { value: o.value }, o.label);
    if (o.group) {
      let g = groups.get(o.group);
      if (!g) {
        g = h('optgroup', { label: o.group });
        groups.set(o.group, g);
        sel.append(g);
      }
      g.append(opt);
    } else sel.append(opt);
  }
  sel.value = value;
  return h('label', { class: 'row select' }, h('span', { class: 'label' }, label), sel);
}

export function toggleRow(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox', checked: value, onchange: () => onChange(input.checked) });
  return h('label', { class: 'row toggle' }, h('span', { class: 'label' }, label), input, h('span', { class: 'switch' }));
}

export function colorRow(label: string, value: string, onChange: (v: string) => void): HTMLElement {
  const input = h('input', { type: 'color', value, oninput: () => onChange(input.value) });
  return h('label', { class: 'row color' }, h('span', { class: 'label' }, label), input);
}

export function segmented(value: string, options: [string, string][], onChange: (v: string) => void): HTMLElement {
  const wrap = h('div', { class: 'segmented' });
  for (const [v, l] of options) {
    wrap.append(
      h('button', {
        type: 'button',
        class: v === value ? 'on' : '',
        onclick: () => {
          wrap.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
          wrap.querySelector(`[data-v="${v}"]`)?.classList.add('on');
          onChange(v);
        },
        'data-v': v,
      }, l),
    );
  }
  return wrap;
}

/** Builds the right control for a ParamDef. */
export function paramControl(def: ParamDef, value: ParamValue | undefined, onChange: (v: ParamValue) => void): HTMLElement {
  switch (def.type) {
    case 'range':
      return rangeRow({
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
  }
}
