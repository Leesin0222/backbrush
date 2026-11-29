import { expect, test, type Download, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canEncode } from './helpers';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

async function boot(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await page.evaluate(() => (localStorage.clear(), localStorage.setItem('backbrush.onboarded', '1')));
  await page.reload();
  // the first render can be slow on CPU-only CI browsers (no WebGL)
  await expect(page.locator('#status')).toHaveText(/\d+×\d+ · \d+ ms/, { timeout: 30_000 });
  return errors;
}

async function openSection(page: Page, id: string): Promise<void> {
  const d = page.locator(`details[data-id="${id}"]`);
  if (!(await d.evaluate((el) => (el as HTMLDetailsElement).open))) await d.locator(':scope > summary').click();
}

async function exportAs(page: Page, format: string): Promise<{ download: Download; bytes: Buffer }> {
  await openSection(page, 'export');
  await page.locator('details[data-id="export"] select').first().selectOption(format);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 90_000 }),
    page.locator('details[data-id="export"] .btn.accent').click(),
  ]);
  const path = await download.path();
  return { download, bytes: readFileSync(path!) };
}

async function setRange(page: Page, section: string, label: string, value: number): Promise<void> {
  await openSection(page, section);
  const row = page.locator(`details[data-id="${section}"] .row.range`, { hasText: label }).first();
  await row.locator('input[type="range"]').evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = String(v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function openFile(page: Page, path: string): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open…' }).click()]);
  await chooser.setFiles(path);
}

test('renders the built-in sample with no errors', async ({ page }) => {
  const errors = await boot(page);
  await expect(page.locator('#hint')).toBeVisible();
  await expect(page.locator('details[data-id="source"] .info')).toContainText('backbrush-sample');
  expect(errors).toEqual([]);
});

test('exports PNG, SVG and an animated GIF', async ({ page }) => {
  const errors = await boot(page);
  const png = await exportAs(page, 'png');
  expect(png.bytes.subarray(1, 4).toString()).toBe('PNG');
  const svg = await exportAs(page, 'svg');
  expect(svg.bytes.toString('utf8', 0, 4)).toBe('<svg');
  await setRange(page, 'animation', 'Noise boil', 6);
  const gif = await exportAs(page, 'gif');
  expect(gif.bytes.toString('latin1', 0, 6)).toBe('GIF89a');
  // 2 s at 12 fps → 24 image descriptors
  const frames = gif.bytes.toString('latin1').split('\x00\x2c\x00\x00\x00\x00').length - 1;
  expect(frames).toBeGreaterThanOrEqual(20);
  expect(errors).toEqual([]);
});

test('video in → MP4 out, with the source audio track', async ({ page }) => {
  const errors = await boot(page);
  test.skip(!(await canEncode(page, 'avc1.42001f')), 'this browser has no H.264 encoder');
  await openFile(page, fixture('clip.webm'));
  await expect(page.locator('details[data-id="source"] .info')).toContainText('VIDEO clip.webm');
  const mp4 = await exportAs(page, 'mp4');
  expect(mp4.download.suggestedFilename()).toBe('clip-dithered.mp4');
  const text = mp4.bytes.toString('latin1');
  expect(text).toContain('ftyp');
  expect(text).toContain('avc1');
  expect(text.includes('mp4a') || text.includes('Opus')).toBe(true);
  expect(errors).toEqual([]);
});

test('algorithm gallery switches the algorithm', async ({ page }) => {
  await boot(page);
  await page.keyboard.press('g');
  await expect(page.locator('.gallery .tile')).toHaveCount(37);
  await page.locator('.tile[title="ASCII / Glyphs"]').click();
  await expect(page.locator('.gallery')).toHaveCount(0);
  await expect(page.locator('details[data-id="dither"] .algo-picker select')).toHaveValue('ascii');
});

test('keyframes animate a slider over time', async ({ page }) => {
  await boot(page);
  await openSection(page, 'adjust');
  const row = page.locator('details[data-id="adjust"] .row.range', { hasText: 'Contrast' }).first();
  await row.hover();
  await row.locator('.kf').click(); // key at t=0 with value 0
  await page.locator('#scrub').evaluate((el) => {
    const s = el as HTMLInputElement;
    s.value = '1';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await setRange(page, 'adjust', 'Contrast', 0.8); // auto-keys at the end of the loop
  await openSection(page, 'keyframes');
  await expect(page.locator('.kf-track')).toHaveCount(1);
  await expect(page.locator('.kf-chip')).toHaveCount(2);
  await expect(page.locator('.kf-marker')).toHaveCount(2);
  // halfway through, the slider shows an in-between value
  await page.locator('#scrub').evaluate((el) => {
    const s = el as HTMLInputElement;
    s.value = '0.5';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const shown = Number(await row.locator('.val').textContent());
  expect(shown).toBeGreaterThan(0.1);
  expect(shown).toBeLessThan(0.7);
});

test('projects round-trip settings and the source image', async ({ page }) => {
  await boot(page);
  await page.locator('.preset-select').selectOption({ label: 'Newsprint' });
  await expect(page.locator('details[data-id="dither"] .algo-picker select')).toHaveValue('dots');
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('ControlOrMeta+s')]);
  expect(download.suggestedFilename()).toBe('backbrush-sample.backbrush');
  const path = await download.path();

  await page.evaluate(() => (localStorage.clear(), localStorage.setItem('backbrush.onboarded', '1')));
  await page.reload();
  await expect(page.locator('details[data-id="dither"] .algo-picker select')).toHaveValue('floyd-steinberg');
  await openFile(page, path!);
  await expect(page.locator('details[data-id="dither"] .algo-picker select')).toHaveValue('dots');
  await expect(page.locator('details[data-id="source"] .info')).toContainText('backbrush-sample');
});

test('transparency survives to the exported PNG', async ({ page }) => {
  await boot(page);
  await openFile(page, fixture('alpha.png'));
  await page.getByText('Keep transparency').click();
  const { bytes } = await exportAs(page, 'png');
  const transparent = await page.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let clear = 0;
    let solid = 0;
    for (let i = 3; i < d.length; i += 4) d[i] === 0 ? clear++ : d[i] === 255 && solid++;
    return { clear, solid };
  }, bytes.toString('base64'));
  expect(transparent.clear).toBeGreaterThan(1000);
  expect(transparent.solid).toBeGreaterThan(1000);
});

test('presets save through the in-app dialog', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const input = page.locator('.modal input.text-input');
  await expect(input).toBeVisible();
  await input.fill('My test look');
  await input.press('Enter');
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect(page.locator('.preset-select')).toContainText('My test look');
});

test('slider values can be typed in place', async ({ page }) => {
  await boot(page);
  const row = page.locator('details[data-id="dither"] .row.range', { hasText: 'Bias' }).first();
  await row.locator('.val').click();
  const num = row.locator('input.num-input');
  await num.fill('0.25');
  await num.press('Enter');
  await expect(row.locator('.val')).toHaveText('0.25');
});

test('SVG export rasterizes to the same pixels as PNG export', async ({ page }) => {
  await boot(page);
  const png = await exportAs(page, 'png');
  const svg = await exportAs(page, 'svg');
  const diff = await page.evaluate(
    async ({ pngB64, svgText }) => {
      const load = async (url: string) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
      };
      const a = await load(`data:image/png;base64,${pngB64}`);
      const b = await load(URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' })));
      const px = (img: HTMLImageElement) => {
        const c = new OffscreenCanvas(a.naturalWidth, a.naturalHeight);
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0, a.naturalWidth, a.naturalHeight);
        return g.getImageData(0, 0, a.naturalWidth, a.naturalHeight).data;
      };
      const pa = px(a);
      const pb = px(b);
      let bad = 0;
      for (let i = 0; i < pa.length; i += 4) if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 30) bad++;
      return bad / (pa.length / 4);
    },
    { pngB64: png.bytes.toString('base64'), svgText: svg.bytes.toString('utf8') },
  );
  expect(diff).toBeLessThan(0.002);
});
