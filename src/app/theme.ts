/**
 * Dark (ink) or light (paper) interface. Follows the system until the user picks one.
 * index.html applies the stored choice before first paint; this keeps it in sync afterwards.
 */
export type Theme = 'light' | 'dark';

const KEY = 'backbrush.theme';
const query = window.matchMedia('(prefers-color-scheme: light)');
const listeners = new Set<(t: Theme) => void>();

function stored(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

export function currentTheme(): Theme {
  return stored() ?? (query.matches ? 'light' : 'dark');
}

function apply(): void {
  const t = currentTheme();
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'light' ? '#f1ede3' : '#0e0e10');
  for (const fn of listeners) fn(t);
}

export function setTheme(t: Theme): void {
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* private mode: still switch for this session */
  }
  apply();
}

export function onThemeChange(fn: (t: Theme) => void): void {
  listeners.add(fn);
}

/** A CSS custom property's current value (for canvas drawing). */
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

query.addEventListener('change', () => {
  if (!stored()) apply();
});
apply();
