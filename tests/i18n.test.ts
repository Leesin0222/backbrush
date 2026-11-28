import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { ALGORITHMS, CATEGORY_LABELS } from '../src/engine/dither';
import { EFFECTS } from '../src/engine/effects';
import { EASES } from '../src/engine/keyframes';
import { KO } from '../src/app/i18n-ko';

/** Strings that are deliberately not translated (format names, proper nouns, symbol charsets). */
const KEEP = new Set(['Backbrush', 'PNG', 'JPG', 'WebP', 'MP4 (H.264)', 'WebM (VP9)', 'GPU', 'EN', 'ASCII  .:-=+*#%@', 'Blocks ░▒▓█', 'Binary 0 1', 'Dense MW#@']);

function uiStrings(): Set<string> {
  const out = new Set<string>();
  const add = (s: string) => /[A-Za-z]/.test(s) && !KEEP.has(s) && out.add(s);
  for (const a of ALGORITHMS)
    for (const p of a.params) {
      add(p.label);
      if (p.type === 'select') p.options.forEach((o) => add(o.label));
    }
  for (const e of EFFECTS) {
    add(e.name);
    for (const p of e.params) {
      add(p.label);
      if (p.type === 'select') p.options.forEach((o) => add(o.label));
    }
  }
  Object.values(CATEGORY_LABELS).forEach(add);
  EASES.forEach(([, l]) => add(l));
  const str = `'((?:[^'\\\\]|\\\\.)*)'`;
  const patterns = [
    new RegExp(`\\bt\\(\\s*${str}`, 'g'),
    new RegExp(`\\bhint\\(\\s*${str}`, 'g'),
    new RegExp(`\\b(?:selectRow|toggleRow|textRow|colorRow|askText|section)\\(\\s*${str}`, 'g'),
    new RegExp(`\\b(?:label|title): ${str}`, 'g'),
    new RegExp(`\\[\\s*'[a-z]+',\\s*'([A-Z][^']*)'\\s*\\]`, 'g'),
    new RegExp(`\\brow\\(\\s*'[a-zA-Z]+',\\s*${str}`, 'g'),
    new RegExp(`\\?\\s*'([A-Z][^']*)'\\s*:\\s*'([A-Z][^']*)'`, 'g'),
  ];
  for (const f of readdirSync('src/app').filter((n) => n.endsWith('.ts') && !n.startsWith('i18n'))) {
    const code = readFileSync(`src/app/${f}`, 'utf8');
    for (const re of patterns)
      for (const m of code.matchAll(re)) {
        add(m[1].replace(/\\'/g, "'"));
        if (m[2]) add(m[2].replace(/\\'/g, "'"));
      }
  }
  return out;
}

describe('i18n', () => {
  it('every UI string has a Korean translation', () => {
    // sanity: the scanner really sees the UI (guards against a silently broken regex)
    const all = uiStrings();
    expect(all.size).toBeGreaterThan(250);
    for (const probe of ['Paint mask', 'Bloom Glow', 'Gamma-correct (linear light)', 'Export {fmt}', 'Cell size']) expect(all.has(probe), probe).toBe(true);
    const missing = [...uiStrings()].filter((s) => !(s in KO));
    expect(missing).toEqual([]);
  });

  it('translations keep their {placeholders}', () => {
    for (const [en, ko] of Object.entries(KO)) {
      const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(vars(ko), en).toBe(vars(en));
    }
  });
});

describe('copy style', () => {
  it('uses no em dashes in UI strings, docs or markup', () => {
    const files = ['README.md', 'index.html', ...readdirSync('src/app').map((f) => `src/app/${f}`), ...readdirSync('src/engine').map((f) => `src/engine/${f}`)];
    const hits = files.filter((f) => f.endsWith('.ts') || f.endsWith('.md') || f.endsWith('.html')).filter((f) => readFileSync(f, 'utf8').includes('\u2014'));
    expect(hits).toEqual([]);
  });
});
