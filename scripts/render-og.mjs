#!/usr/bin/env node
/**
 * Renders public/og.png (1200×630 link-preview card) from the real app:
 * builds, serves the production bundle, applies a preset, exports the dithered
 * sample, and composes it with the wordmark in the browser.
 *
 *   node scripts/render-og.mjs [preset name]
 */
import { chromium } from '@playwright/test';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const preset = process.argv[2] ?? 'Riso Zine';
execSync('npx vite build', { stdio: 'inherit' });
const server = spawn('npx', ['vite', 'preview', '--port', '4180', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
try {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: 'en-US', colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('backbrush.onboarded', '1'));
  await page.goto('http://localhost:4180/');
  await page.waitForSelector('#status:has-text("ms")');
  await page.locator('.preset-select').selectOption({ label: preset });
  await page.waitForTimeout(800);
  await page.locator('details[data-id="export"] > summary').click();
  await page.locator('details[data-id="export"] select').first().selectOption('png');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('details[data-id="export"] .btn.accent').click()]);
  const png = readFileSync(await dl.path()).toString('base64');
  const bayer = readFileSync('src/brand/bayer-idle-sticker.png').toString('base64');
  const card = await page.evaluate(async ([b64, bayerB64]) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const mascot = new Image();
    mascot.src = `data:image/png;base64,${bayerB64}`;
    await mascot.decode();
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 630;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    // cover-crop the dithered frame
    const s = Math.max(1200 / img.width, 630 / img.height);
    const w = img.width * s;
    const h = img.height * s;
    g.drawImage(img, (1200 - w) / 2, (630 - h) / 2, w, h);
    const grad = g.createLinearGradient(0, 630, 0, 330);
    grad.addColorStop(0, 'rgba(10,10,12,0.92)');
    grad.addColorStop(1, 'rgba(10,10,12,0)');
    g.fillStyle = grad;
    g.fillRect(0, 300, 1200, 330);
    // Bayer stands in the bottom-right corner
    const mh = 300;
    const mw = (mascot.width / mascot.height) * mh;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(mascot, 1200 - mw - 40, 630 - mh - 20, mw, mh);
    g.fillStyle = '#ffffff';
    g.font = '800 76px ui-monospace, "SF Mono", Menlo, monospace';
    g.fillText('BACKBRUSH', 62, 516);
    g.fillStyle = '#ff4f9a';
    g.fillRect(62 + g.measureText('BACKBRUSH').width + 8, 498, 18, 18);
    g.font = '500 28px ui-sans-serif, -apple-system, "Segoe UI", sans-serif';
    g.fillStyle = 'rgba(255,255,255,0.86)';
    g.fillText('Retro dithering studio · images, video & animation', 66, 568);
    g.font = '500 22px ui-monospace, Menlo, monospace';
    g.fillStyle = '#ff4f9a';
    g.fillText('yongjincompany.com/backbrush', 66, 604);
    return c.toDataURL('image/png').split(',')[1];
  }, [png, bayer]);
  writeFileSync('public/og.png', Buffer.from(card, 'base64'));
  try {
    // 128-colour palette PNG keeps the card small (~250 KB) without touching the dither
    execSync('ffmpeg -v error -y -i public/og.png -vf "split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=none" public/og.q.png && mv public/og.q.png public/og.png');
  } catch {
    console.warn('ffmpeg not found; leaving a full-colour og.png');
  }
  console.log('wrote public/og.png');
  await browser.close();
} finally {
  server.kill();
}
