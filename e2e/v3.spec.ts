import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canEncode } from './helpers';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

async function boot(page: Page, query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/' + query);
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

async function exportBytes(page: Page, format: string): Promise<Buffer> {
  await openSection(page, 'export');
  await page.locator('details[data-id="export"] select').first().selectOption(format);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.locator('details[data-id="export"] .btn.accent').click()]);
  return readFileSync((await dl.path())!);
}

async function openVideo(page: Page): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open…' }).click()]);
  await chooser.setFiles(fixture('clip.webm'));
  await expect(page.locator('details[data-id="source"] .info')).toContainText('VIDEO clip.webm');
}

test('share links carry a look to a fresh page', async ({ page, context }) => {
  await boot(page);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text: string) => {
      (window as unknown as { __copied: string }).__copied = text;
    };
  });
  await page.locator('.preset-select').selectOption({ label: 'Handheld LCD' });
  await page.getByRole('button', { name: 'Copy link' }).click();
  const url = await page.evaluate(() => (window as unknown as { __copied: string }).__copied);
  expect(url).toMatch(/#look=1[\w-]+$/);

  const other = await context.newPage();
  await other.goto(url);
  await expect(other.locator('details[data-id="dither"] .algo-picker select')).toHaveValue('bayer4');
  await expect(other.locator('details[data-id="palette"] .badge')).toHaveText('4 colors');
  expect(new URL(other.url()).hash).toBe(''); // cleaned so a reload doesn't re-apply it
});

test('Korean UI toggles and persists', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '한국어' }).click();
  await expect(page.locator('details[data-id="source"] summary .title')).toHaveText('소스');
  await expect(page.getByRole('button', { name: '열기…' })).toBeVisible();
  await page.reload();
  await expect(page.locator('details[data-id="dither"] summary .title')).toHaveText('디더');
  await page.getByRole('button', { name: 'EN' }).click();
  await expect(page.locator('details[data-id="source"] summary .title')).toHaveText('Source');
});

test('mask painting keeps the original where painted', async ({ page }) => {
  await boot(page);
  await openSection(page, 'mask');
  await page.getByRole('button', { name: 'Paint mask' }).click();
  await page.locator('details[data-id="mask"] .row.range', { hasText: 'Brush size' }).locator('input').evaluate((el) => {
    (el as HTMLInputElement).value = '300';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const box = (await page.locator('.viewer-canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator('#status')).toContainText('mask');
  const png = await exportBytes(page, 'png');
  const colors = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    const set = new Set<number>();
    for (let i = 0; i < d.length; i += 16) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return set.size;
  }, png.toString('base64'));
  expect(colors).toBeGreaterThan(50); // the 2-colour dither plus untouched photo pixels
});

test('palette library: gradients and pasted hex codes', async ({ page }) => {
  await boot(page);
  await openSection(page, 'palette');
  await page.getByRole('button', { name: 'Palette library…' }).click();
  await expect(page.locator('.pal-card')).toHaveCount(18);
  await page.getByRole('button', { name: 'Use gradient' }).click();
  await expect(page.locator('.swatches .swatch:not(.add)')).toHaveCount(5);
  await page.getByRole('button', { name: 'Palette library…' }).click();
  await page.locator('.pal-panel textarea').fill('#1a1c2c #5d275d #b13e53');
  await page.getByRole('button', { name: 'Use these colors' }).click();
  await expect(page.locator('.swatches .swatch:not(.add)')).toHaveCount(3);
});

test('video: detects fps, exports a trimmed WebM with audio', async ({ page }) => {
  await boot(page);
  test.skip(!(await canEncode(page, 'vp8')) && !(await canEncode(page, 'vp09.00.10.08')), 'this browser has no VP8/VP9 encoder');
  await openVideo(page);
  await openSection(page, 'animation');
  await expect(page.locator('details[data-id="animation"] .row.range', { hasText: 'Frame rate' }).locator('.val')).toHaveText('24 fps', { timeout: 10_000 });
  await openSection(page, 'export');
  await page.locator('details[data-id="export"] select').first().selectOption('webm');
  const setRange = (label: string, v: number) =>
    page.locator('details[data-id="export"] .row.range', { hasText: label }).first().locator('input').evaluate((el, value) => {
      (el as HTMLInputElement).value = String(value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, v);
  await setRange('Start', 0.5);
  await setRange('End', 1.5);
  await page.locator('details[data-id="export"] select').first().selectOption('webm'); // refresh info line
  await expect(page.locator('details[data-id="export"] .info')).toContainText('24 frames @ 24 fps');
  const webm = await exportBytes(page, 'webm');
  expect(webm.subarray(0, 4).toString('hex')).toBe('1a45dfa3'); // EBML
  const text = webm.toString('latin1');
  expect(text.includes('V_VP9') || text.includes('V_VP8')).toBe(true);
  expect(text).toContain('A_OPUS');
  await expect(page.locator('#toast')).toContainText('24 frames + audio');
});

test('ASCII text portrait reveals its text field', async ({ page }) => {
  const errors = await boot(page);
  await page.locator('details[data-id="dither"] .algo-picker select').selectOption('ascii');
  await page.locator('details[data-id="dither"] select', { hasText: 'Text portrait' }).selectOption('text');
  const field = page.locator('details[data-id="dither"] .row.text input');
  await expect(field).toBeVisible();
  await field.fill('DITHER ');
  await expect(page.locator('#status')).toHaveText(/ms/);
  expect(errors).toEqual([]);
});

test('GPU preview matches the CPU renderer', async ({ page }) => {
  await boot(page, '?debug');
  const result = await page.evaluate(async () => {
    type AnyApp = {
      gpuSupported: boolean;
      store: { update: (fn: (s: { dither: { algorithm: string; colorMode: string; linear: boolean }; palette: { colors: string[] } }) => void, k?: string) => void };
      job: (t: number) => object;
      renderer: { preview: (j: object) => Promise<{ data: Uint8ClampedArray; gpu: boolean } | null>; render: (j: object) => Promise<{ data: Uint8ClampedArray }> };
      ui: { time: number };
    };
    const app = (window as unknown as { __app: AnyApp }).__app;
    await new Promise((r) => setTimeout(r, 300));
    if (!app.gpuSupported) return { supported: false, cases: [] as { algo: string; mismatch: number; gpu: boolean }[] };
    const cases = [];
    for (const [algo, mode, linear] of [['bayer8', 'ramp', false], ['blue', 'rgb', true], ['dots', 'ramp', true], ['ign', 'rgb', false]] as const) {
      app.store.update((s) => {
        s.dither.algorithm = algo;
        s.dither.colorMode = mode;
        s.dither.linear = linear;
        s.palette.colors = ['#1a0b2e', '#4c1d6b', '#d1388f', '#ff8f6b', '#ffe29a', '#5ad1e6'];
      });
      const job = app.job(app.ui.time);
      const gpu = await app.renderer.preview({ ...job, preferGpu: true });
      const cpu = await app.renderer.render(job);
      let diff = 0;
      for (let i = 0; i < cpu.data.length; i += 4) if (gpu!.data[i] !== cpu.data[i] || gpu!.data[i + 1] !== cpu.data[i + 1] || gpu!.data[i + 2] !== cpu.data[i + 2]) diff++;
      cases.push({ algo, mismatch: diff / (cpu.data.length / 4), gpu: gpu!.gpu });
    }
    return { supported: true, cases };
  });
  test.skip(!result.supported, 'WebGL2 not available in this browser');
  console.log('gpu parity', JSON.stringify(result.cases));
  for (const c of result.cases) {
    expect(c.gpu, c.algo).toBe(true);
    expect(c.mismatch, c.algo).toBeLessThan(0.01);
  }
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 3 });

  test('fits a phone screen', async ({ page }) => {
    const errors = await boot(page);
    // body has overflow:hidden, so measure every container rather than the document
    const overflow = await page.evaluate(() =>
      Math.max(...['html', 'body', '#topbar', '#layout', '#sidebar', '#timeline'].map((q) => document.querySelector(q)!.scrollWidth)) - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole('button', { name: 'Open…' })).toBeVisible();
    await expect(page.locator('.viewer-canvas')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('the top bar fits and extra actions live in the ⋯ menu', async ({ page }) => {
    const errors = await boot(page);
    const bar = await page.locator('#topbar').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(bar).toBeLessThanOrEqual(0);
    await expect(page.getByRole('button', { name: 'Copy link' })).toBeHidden();
    await page.getByRole('button', { name: 'More' }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Save as preset' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(menu.getByRole('menuitem').last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'More' })).toBeFocused();
    // switching language from the menu
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: '한국어' }).click();
    await expect(page.getByRole('button', { name: '더 보기' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('the settings sheet expands, collapses and drags', async ({ page }) => {
    await boot(page);
    const layout = page.locator('#layout');
    const handle = page.locator('#sheet-handle');
    const sheetH = () => page.locator('#sidebar').evaluate((el) => el.getBoundingClientRect().height);
    await expect(layout).toHaveAttribute('data-sheet', 'peek');
    const peek = await sheetH();
    await handle.click();
    await expect(layout).toHaveAttribute('data-sheet', 'full');
    await expect.poll(sheetH).toBeGreaterThan(peek + 100);
    await handle.press('ArrowDown');
    await handle.press('ArrowDown');
    await expect(layout).toHaveAttribute('data-sheet', 'min');
    await expect.poll(sheetH).toBeLessThan(2);
    // drag the handle up and it snaps to the nearest height
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y - 330, { steps: 6 });
    await page.mouse.up();
    await expect(layout).toHaveAttribute('data-sheet', 'peek');
    await expect(handle).toHaveAttribute('aria-expanded', 'true');
  });

  test('pinch-zooms the canvas', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'multi-touch is driven through the Chrome DevTools protocol');
    await boot(page);
    const before = parseInt((await page.locator('#zoom-label').textContent())!, 10);
    const box = (await page.locator('.viewer-canvas').boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', d: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [
          { x: cx - d, y: cy, id: 1 },
          { x: cx + d, y: cy, id: 2 },
        ],
      });
    await touch('touchStart', 30);
    for (let d = 40; d <= 120; d += 10) await touch('touchMove', d);
    await touch('touchEnd', 0);
    await expect.poll(async () => parseInt((await page.locator('#zoom-label').textContent())!, 10)).toBeGreaterThan(before * 2);
  });
});

test('preset gallery applies a preset', async ({ page }) => {
  await boot(page);
  await page.keyboard.press('p');
  await expect(page.locator('.gallery .tile')).toHaveCount(15);
  // thumbnails actually render
  await expect.poll(() => page.locator('.gallery .tile canvas').first().evaluate((c) => (c as HTMLCanvasElement).width)).toBeGreaterThan(1);
  await page.locator('.tile[title="CMYK Print"]').click();
  await expect(page.locator('.gallery')).toHaveCount(0);
  await expect(page.locator('details[data-id="dither"] .algo-picker select')).toHaveValue('cmyk');
});

test('share sends the exported file to the system share sheet', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    const w = window as unknown as { __shared: File[] };
    navigator.canShare = () => true;
    navigator.share = async (data?: ShareData) => {
      w.__shared = (data?.files ?? []) as File[];
    };
  });
  await page.locator('details[data-id="export"] > summary').click();
  // the button appears once the panel re-renders with share support
  await page.locator('details[data-id="export"] select').first().selectOption('png');
  await page.getByRole('button', { name: 'Share…' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __shared?: File[] }).__shared?.[0]?.name)).toBe('backbrush-sample-dithered.png');
});

test('installable and works offline', async ({ page, context, browserName }) => {
  await boot(page);
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href;
    return (await fetch(href)).json();
  });
  expect(manifest.name).toBe('Backbrush');
  expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
  test.skip(browserName !== 'chromium', 'Playwright drives service workers in Chromium only');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload(); // now controlled by the worker
  await expect(page.locator('#status')).toHaveText(/ms/);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#status')).toHaveText(/\d+×\d+ · \d+ ms/);
  await expect(page.locator('details[data-id="source"] .info')).toContainText('backbrush-sample');
  await context.setOffline(false);
});
