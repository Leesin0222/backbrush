#!/usr/bin/env node
/**
 * Renders the README images in docs/ from the real app (production build):
 *   hero.png   original | dithered split
 *   looks.png  one scene, six presets
 *   app.png    the editor UI
 *   demo.gif   an animated look, exported by the app itself
 *
 *   node scripts/render-docs.mjs
 */
import { chromium } from '@playwright/test';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

execSync('npx vite build', { stdio: 'inherit' });
const server = spawn('npx', ['vite', 'preview', '--port', '4181', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const URL = 'http://localhost:4181/?debug';

async function boot(page) {
  await page.goto(URL);
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('backbrush.onboarded', '1');
    localStorage.setItem('backbrush.lang', 'en');
  });
  await page.reload();
  await page.waitForSelector('#status:has-text("ms")');
}

/** Exports the current look as PNG/GIF through the app's own export flow. */
async function exportAs(page, format) {
  const d = page.locator('details[data-id="export"]');
  if (!(await d.evaluate((el) => el.open))) await d.locator(':scope > summary').click();
  await d.locator('select').first().selectOption(format);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), d.locator('.btn.accent').click()]);
  return readFileSync(await dl.path());
}

async function preset(page, label) {
  await page.locator('.preset-select').selectOption({ label });
  await page.waitForTimeout(500);
}

const compose = (page, fn, arg) => page.evaluate(fn, arg).then((b64) => Buffer.from(b64, 'base64'));

try {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: 'en-US', colorScheme: 'dark' });
  await boot(page);

  // hero: the untouched render on the left, a 1-bit dither on the right
  await preset(page, 'Classic Ink');
  await page.evaluate(() => window.__app.store.update((s) => (s.pixelSize = 1), 'structure'));
  await page.waitForTimeout(600);
  const dithered = (await exportAs(page, 'png')).toString('base64');
  const original = readFileSync('src/assets/sample.jpg').toString('base64');
  const hero = await compose(
    page,
    async ({ original, dithered }) => {
      const load = async (src) => {
        const i = new Image();
        i.src = src;
        await i.decode();
        return i;
      };
      const [a, b] = await Promise.all([load(`data:image/jpeg;base64,${original}`), load(`data:image/png;base64,${dithered}`)]);
      const W = 1600, H = 720;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d');
      const s = Math.max(W / a.width, H / a.height);
      const dw = a.width * s, dh = a.height * s, dx = (W - dw) / 2, dy = (H - dh) / 2;
      g.drawImage(a, dx, dy, dw, dh);
      g.save();
      g.beginPath();
      g.moveTo(W * 0.56, 0);
      g.lineTo(W, 0);
      g.lineTo(W, H);
      g.lineTo(W * 0.44, H);
      g.closePath();
      g.clip();
      g.imageSmoothingEnabled = false;
      g.drawImage(b, dx, dy, dw, dh);
      g.restore();
      g.strokeStyle = '#ff4f9a';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(W * 0.56, 0);
      g.lineTo(W * 0.44, H);
      g.stroke();
      return c.toDataURL('image/png').split(',')[1];
    },
    { original, dithered },
  );
  writeFileSync('docs/hero.png', hero);

  // looks: one scene through six presets
  const looks = [];
  for (const name of ['Newsprint', 'Handheld LCD', 'Riso Zine', 'CMYK Print', 'Vapor Glitch', 'Terminal Text']) {
    await preset(page, name);
    looks.push({ name, png: (await exportAs(page, 'png')).toString('base64') });
  }
  const grid = await compose(
    page,
    async (looks) => {
      const cols = 3, tw = 520, th = 325, gap = 20, label = 34;
      const W = cols * tw + (cols + 1) * gap;
      const H = 2 * (th + label) + 3 * gap;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d');
      g.fillStyle = '#0c0c0e';
      g.fillRect(0, 0, W, H);
      for (let i = 0; i < looks.length; i++) {
        const img = new Image();
        img.src = `data:image/png;base64,${looks[i].png}`;
        await img.decode();
        const x = gap + (i % cols) * (tw + gap);
        const y = gap + Math.floor(i / cols) * (th + label + gap);
        // 1:1 crop around the chrome sphere so the actual dither texture shows (no resampling)
        const sx = Math.round(Math.min(img.width - tw, Math.max(0, img.width * 0.3 - tw / 2)));
        const sy = Math.round(Math.min(img.height - th, Math.max(0, img.height * 0.56 - th / 2)));
        g.save();
        g.beginPath();
        g.roundRect(x, y, tw, th, 6);
        g.clip();
        g.drawImage(img, sx, sy, tw, th, x, y, tw, th);
        g.restore();
        g.fillStyle = 'rgba(233,231,225,0.82)';
        g.font = '600 15px ui-monospace, "SF Mono", Menlo, monospace';
        g.fillText(looks[i].name.toUpperCase(), x + 2, y + th + 24);
      }
      return c.toDataURL('image/png').split(',')[1];
    },
    looks,
  );
  writeFileSync('docs/looks.png', grid);

  // app: the editor, mid-session
  await boot(page);
  await preset(page, 'Riso Zine');
  // close Source and Dither, open Effects so the stack is visible
  for (const [id, open] of [['source', false], ['dither', false], ['palette', true], ['effects', true]]) {
    const d = page.locator(`details[data-id="${id}"]`);
    if ((await d.evaluate((el) => el.open)) !== open) await d.locator(':scope > summary').click();
  }
  // a couple of animated values, shown in the curve editor
  await page.evaluate(() => {
    const app = window.__app;
    const d = app.duration;
    app.store.update((s) => {
      s.keyframes = {
        'adjust.contrast': [
          { t: 0, v: 0, ease: 'smooth' },
          { t: d * 0.45, v: 0.8, ease: 'smooth' },
          { t: d, v: -0.3, ease: 'smooth' },
        ],
        'dither.spread': [
          { t: 0, v: 0.3, ease: 'linear' },
          { t: d * 0.7, v: 1.4, ease: 'smooth' },
          { t: d, v: 0.9, ease: 'smooth' },
        ],
      };
    }, 'structure');
  });
  await page.keyboard.press('k');
  await page.mouse.move(10, 10);
  await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById('toast')?.remove());
  writeFileSync('docs/app.png', await page.screenshot({ type: 'png' }));

  // demo: an animated look, small enough for a README
  await boot(page);
  await preset(page, 'Breathing Halftone');
  await page.evaluate(() => {
    const app = window.__app;
    app.ui.maxSize = 560;
    app.store.update((s) => {
      s.animation.fps = 12;
    }, 'structure');
  });
  await page.waitForTimeout(500);
  writeFileSync('docs/demo.gif', await exportAs(page, 'gif'));

  await browser.close();
} finally {
  server.kill();
}

// keep the repo light: palette-quantise the PNGs (the dithers survive untouched)
for (const f of ['hero', 'looks', 'app']) {
  try {
    execSync(
      `ffmpeg -v error -y -i docs/${f}.png -vf "split[a][b];[a]palettegen=max_colors=192:stats_mode=full[p];[b][p]paletteuse=dither=none" docs/${f}.q.png && mv docs/${f}.q.png docs/${f}.png`,
    );
  } catch {
    console.warn(`ffmpeg missing; ${f}.png left full-colour`);
  }
}
console.log('docs/ updated');
