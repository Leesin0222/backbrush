#!/usr/bin/env node
// Checks the production build in dist/ against size-budget.json.
// Run after `npm run build`. Exits 1 if any measurement is over its budget.
//
//   js        gzip size of every .js file (app chunks, worker chunks, sw.js)
//   largestJs gzip size of the single largest .js file
//   css       gzip size of every .css file
//   assets    raw size of images and fonts (already compressed formats, so no gzip)

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const budgetFile = join(root, 'size-budget.json');

const IMAGE_FONT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.woff', '.woff2', '.ttf', '.otf']);

if (!existsSync(dist)) {
  console.error('dist/ not found. Run `npm run build` first.');
  process.exit(1);
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const gz = (buf) => gzipSync(buf, { level: 9 }).length;

let js = 0;
let css = 0;
let assets = 0;
let largest = { name: '-', size: 0 };

for (const file of walk(dist)) {
  const ext = extname(file).toLowerCase();
  if (ext === '.map') continue;
  const buf = readFileSync(file);
  if (ext === '.js' || ext === '.mjs') {
    const size = gz(buf);
    js += size;
    if (size > largest.size) largest = { name: relative(dist, file), size };
  } else if (ext === '.css') {
    css += gz(buf);
  } else if (IMAGE_FONT.has(ext)) {
    assets += buf.length;
  }
}

const budget = JSON.parse(readFileSync(budgetFile, 'utf8'));
const rows = [
  { key: 'js', label: 'JS total (gzip)', size: js },
  { key: 'largestJs', label: `Largest JS chunk (gzip) ${largest.name}`, size: largest.size },
  { key: 'css', label: 'CSS total (gzip)', size: css },
  { key: 'assets', label: 'Images + fonts (raw)', size: assets },
];

const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
let failed = false;
const table = rows.map((r) => {
  const limit = budget[r.key];
  if (typeof limit !== 'number') {
    failed = true;
    return [r.label, kb(r.size), 'missing', 'NO BUDGET'];
  }
  const over = r.size > limit;
  if (over) failed = true;
  return [r.label, kb(r.size), kb(limit), over ? 'OVER' : 'OK'];
});

const header = ['Name', 'Size', 'Budget', 'Status'];
const widths = header.map((h, i) => Math.max(h.length, ...table.map((row) => row[i].length)));
const line = (cells) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
console.log(line(header));
console.log(widths.map((w) => '-'.repeat(w)).join('  '));
for (const row of table) console.log(line(row));

if (failed) {
  console.error('\nSize budget exceeded. If the growth is intended, raise the limit in size-budget.json.');
  process.exit(1);
}
console.log('\nAll sizes within budget.');
