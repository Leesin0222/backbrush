export type ParamValue = number | boolean | string;
export type Params = Record<string, ParamValue>;

interface BaseDef {
  key: string;
  label: string;
  hint?: string;
  /** Only show the control when this returns true for the current params. */
  showIf?: (p: Params) => boolean;
}

export interface RangeDef extends BaseDef {
  type: 'range';
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
}

export interface SelectDef extends BaseDef {
  type: 'select';
  options: { value: string; label: string }[];
  default: string;
}

export interface ToggleDef extends BaseDef {
  type: 'toggle';
  default: boolean;
}

export interface ColorDef extends BaseDef {
  type: 'color';
  default: string;
}

export interface TextDef extends BaseDef {
  type: 'text';
  default: string;
  maxLength: number;
}

export type ParamDef = RangeDef | SelectDef | ToggleDef | ColorDef | TextDef;

export function defaultParams(defs: readonly ParamDef[]): Params {
  const out: Params = {};
  for (const d of defs) out[d.key] = d.default;
  return out;
}

/** Fill in any keys missing from `p` with defaults, without mutating `p`. */
export function withDefaults(defs: readonly ParamDef[], p: Params | undefined): Params {
  return { ...defaultParams(defs), ...(p ?? {}) };
}

export function num(p: Params, key: string, fallback = 0): number {
  const v = p[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function bool(p: Params, key: string, fallback = false): boolean {
  const v = p[key];
  return typeof v === 'boolean' ? v : fallback;
}

export function str(p: Params, key: string, fallback = ''): string {
  const v = p[key];
  return typeof v === 'string' ? v : fallback;
}

export const range = (
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  def: number,
  unit?: string,
): RangeDef => ({ key, label, type: 'range', min, max, step, default: def, unit });

export const select = (key: string, label: string, options: [string, string][], def: string): SelectDef => ({
  key,
  label,
  type: 'select',
  options: options.map(([value, l]) => ({ value, label: l })),
  default: def,
});

export const toggle = (key: string, label: string, def: boolean): ToggleDef => ({ key, label, type: 'toggle', default: def });

export const color = (key: string, label: string, def: string): ColorDef => ({ key, label, type: 'color', default: def });

export const text = (key: string, label: string, def: string, maxLength = 200): TextDef => ({ key, label, type: 'text', default: def, maxLength });

/** Returns a copy of `def` that is only shown when `cond` holds. */
export function when<T extends ParamDef>(def: T, cond: (p: Params) => boolean): T {
  return { ...def, showIf: cond };
}
