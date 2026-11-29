import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

async function boot(page: Page, query = '', o: { welcome?: boolean } = {}): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/' + query);
  await page.evaluate((welcome) => {
    localStorage.clear();
    if (!welcome) localStorage.setItem('backbrush.onboarded', '1');
  }, !!o.welcome);
  await page.reload();
  await expect(page.locator('#status')).toHaveText(/\d+×\d+ · \d+ ms/, { timeout: 30_000 });
  return errors;
}

async function exportFile(page: Page, format: string): Promise<{ name: string; bytes: Buffer }> {
  const d = page.locator('details[data-id="export"]');
  if (!(await d.evaluate((el) => (el as HTMLDetailsElement).open))) await d.locator(':scope > summary').click();
  await d.locator('select').first().selectOption(format);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), d.locator('.btn.accent').click()]);
  return { name: dl.suggestedFilename(), bytes: readFileSync((await dl.path())!) };
}

/** Chunk types of a PNG/APNG file, in order. */
function pngChunks(b: Buffer): string[] {
  const out: string[] = [];
  for (let p = 8; p < b.length; ) {
    const len = b.readUInt32BE(p);
    out.push(b.toString('latin1', p + 4, p + 8));
    p += 12 + len;
  }
  return out;
}

test('a first visit shows the welcome page and the walkthrough', async ({ page }) => {
  const errors = await boot(page, '', { welcome: true });
  const intro = page.getByRole('dialog', { name: 'A retro dithering studio' });
  await expect(intro).toBeVisible();
  // the looks are rendered live from the sample
  await expect.poll(() => page.locator('.intro-look canvas').first().evaluate((c) => (c as HTMLCanvasElement).width)).toBeGreaterThan(8);
  await page.getByRole('button', { name: 'Get started' }).click();
  await expect(intro).toHaveCount(0);
  const card = page.locator('.tour-card');
  await expect(card).toContainText('1 / 3');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(card).toContainText('2 / 3');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(card).toContainText('3 / 3');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(card).toHaveCount(0);
  // seen once: a reload goes straight to the studio, and the logo brings the page back
  await page.reload();
  await expect(page.locator('#status')).toHaveText(/ms/, { timeout: 30_000 });
  await expect(page.locator('#intro')).toHaveCount(0);
  await page.getByRole('button', { name: 'About Backbrush' }).click();
  await expect(page.locator('#intro')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#intro')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('choosing a look on the welcome page applies it', async ({ page }) => {
  await boot(page, '', { welcome: true });
  await page.locator('.intro-look', { hasText: 'Newsprint' }).click();
  await expect(page.locator('#intro')).toHaveCount(0);
  await expect(page.locator('.preset-select')).toHaveValue('builtin:newsprint');
});

test('the paper theme follows the system and can be switched', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await boot(page);
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  expect(await theme()).toBe('light');
  await page.getByRole('button', { name: 'Switch to the dark theme' }).click();
  expect(await theme()).toBe('dark');
  await page.reload();
  expect(await theme()).toBe('dark');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe('rgb(14, 14, 16)');
});

test('compare puts another look beside the current one', async ({ page }) => {
  await boot(page, '?debug');
  await page.keyboard.press('b');
  const bar = page.locator('#compare-bar select');
  await expect(bar).toBeVisible();
  await bar.selectOption({ label: 'Riso Zine' });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __app: { compareWith: { label: string } | null } }).__app.compareWith?.label))
    .toBe('Riso Zine');
  await bar.selectOption({ label: 'Pin the current look' });
  await expect(bar.locator('option:checked')).toHaveText('Pinned look');
  await page.keyboard.press('b');
  await expect(bar).toBeHidden();
});

test('print plates: one black-on-white PNG per ink', async ({ page }) => {
  await boot(page);
  await page.locator('.preset-select').selectOption({ label: 'Riso Zine' }); // three colours, one of them paper
  const { name, bytes } = await exportFile(page, 'plates');
  expect(name).toMatch(/-plates\.zip$/);
  const files = Object.keys(unzipSync(new Uint8Array(bytes))).sort();
  expect(files.filter((f) => /^\d\d-[0-9a-f]{6}\.png$/.test(f))).toHaveLength(2);
  expect(files).toContain('preview.png');
});

test('animated PNG, sprite sheet and animated WebP exports', async ({ page, browserName }) => {
  test.setTimeout(180_000);
  await boot(page);
  await page.locator('.preset-select').selectOption({ label: 'Boiling Sketch' }); // animated
  const apng = await exportFile(page, 'apng');
  const chunks = pngChunks(apng.bytes);
  expect(chunks[1]).toBe('acTL');
  expect(chunks.filter((c) => c === 'fcTL').length).toBeGreaterThan(1);
  const sheet = await exportFile(page, 'sheet');
  const files = unzipSync(new Uint8Array(sheet.bytes));
  const json = JSON.parse(new TextDecoder().decode(files[Object.keys(files).find((f) => f.endsWith('.json'))!]));
  expect(json.frames.length).toBeGreaterThan(1);
  const webpOption = page.locator('details[data-id="export"] select').first().locator('option[value="webpanim"]');
  if (browserName === 'chromium') {
    const webp = await exportFile(page, 'webpanim');
    expect(webp.bytes.toString('latin1', 8, 12)).toBe('WEBP');
    expect(webp.bytes.toString('latin1').split('ANMF').length - 1).toBeGreaterThan(1);
  } else if (browserName === 'webkit') {
    await expect(webpOption).toBeDisabled(); // Safari can't write WebP
  }
});

test('palettes save as GIMP and Adobe swatch files', async ({ page }) => {
  await boot(page);
  const d = page.locator('details[data-id="palette"]');
  if (!(await d.evaluate((el) => (el as HTMLDetailsElement).open))) await d.locator(':scope > summary').click();
  for (const [item, ext, check] of [
    ['GIMP, Krita, Inkscape (.gpl)', '.gpl', (b: Buffer) => expect(b.toString('utf8')).toMatch(/^GIMP Palette/)],
    ['Adobe swatches (.ase)', '.ase', (b: Buffer) => expect(b.toString('latin1', 0, 4)).toBe('ASEF')],
  ] as const) {
    await d.getByRole('button', { name: 'Save…' }).click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: item }).click()]);
    expect(dl.suggestedFilename().endsWith(ext)).toBe(true);
    check(readFileSync((await dl.path())!));
  }
});

test('video exports use the GPU only when it matches the CPU exactly', async ({ page }) => {
  await boot(page, '?debug');
  type Debug = { __app: { gpuSupported: boolean; ui: { gpu: boolean }; exports: { lastExportGpu: boolean } } };
  const supported = await page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 300));
    return (window as unknown as Debug).__app.gpuSupported;
  });
  test.skip(!supported, 'no WebGL2 here');
  const anim = page.locator('.preset-select');
  await anim.selectOption({ label: 'Breathing Halftone' });
  await page.evaluate(() => {
    const a = (window as unknown as { __app: { store: { update: (fn: (s: { dither: { algorithm: string }; effects: unknown[] }) => void) => void } } }).__app;
    a.store.update((s) => {
      s.dither.algorithm = 'bayer8'; // ordered dithers have an exact GPU path
      s.effects = [];
    });
  });
  const gpu = await exportFile(page, 'gif');
  expect(await page.evaluate(() => (window as unknown as Debug).__app.exports.lastExportGpu)).toBe(true);
  await page.evaluate(() => ((window as unknown as Debug).__app.ui.gpu = false));
  const cpu = await exportFile(page, 'gif');
  expect(Buffer.compare(gpu.bytes, cpu.bytes)).toBe(0);
});
