import { expect, test, type Page } from '@playwright/test';

async function boot(page: Page, query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/' + query);
  await page.evaluate(() => (localStorage.clear(), localStorage.setItem('backbrush.onboarded', '1')));
  await page.reload();
  await expect(page.locator('#status')).toHaveText(/\d+×\d+ · \d+ ms/, { timeout: 30_000 });
  return errors;
}

type AnyApp = {
  gpuSupported: boolean;
  store: { update: (fn: (s: { pixelSize: number; dither: { algorithm: string }; effects: unknown[] }) => void, k?: string) => void };
  job: (t: number) => object;
  renderer: {
    preview: (j: object) => Promise<{ data: Uint8ClampedArray; gpu: boolean } | null>;
    render: (j: object) => Promise<{ data: Uint8ClampedArray }>;
  };
};

test('GPU effects match the CPU renderer', async ({ page }) => {
  await boot(page, '?debug');
  const result = await page.evaluate(async () => {
    const app = (window as unknown as { __app: AnyApp }).__app;
    await new Promise((r) => setTimeout(r, 300));
    if (!app.gpuSupported) return null;
    const stacks: Record<string, unknown[]> = {
      bloom: [{ uid: 'a', type: 'bloom', enabled: true, params: { radius: 6 } }],
      chromatic: [{ uid: 'a', type: 'chromatic', enabled: true, params: { amount: 4 } }],
      scanlines: [{ uid: 'a', type: 'scanlines', enabled: true, params: {} }],
      crt: [{ uid: 'a', type: 'crt', enabled: true, params: {} }],
      grain: [{ uid: 'a', type: 'grain', enabled: true, params: { mono: false } }],
      wave: [{ uid: 'a', type: 'wave', enabled: true, params: {} }],
      mirror: [{ uid: 'a', type: 'mirror', enabled: true, params: { mode: 'quad' } }],
      'invert+shake': [
        { uid: 'a', type: 'invert', enabled: true, params: { amount: 0.6 } },
        { uid: 'b', type: 'shake', enabled: true, params: { amount: 5 } },
      ],
    };
    const out: { name: string; gpu: boolean; mean: number; far: number }[] = [];
    for (const [name, effects] of Object.entries(stacks)) {
      app.store.update((s) => {
        s.pixelSize = 2;
        s.dither.algorithm = 'bayer8';
        s.effects = effects;
      });
      const job = app.job(0.5);
      const gpu = (await app.renderer.preview({ ...job, preferGpu: true }))!;
      const cpu = await app.renderer.render(job);
      let sum = 0;
      let far = 0;
      for (let i = 0; i < cpu.data.length; i += 4) {
        const d = Math.max(Math.abs(gpu.data[i] - cpu.data[i]), Math.abs(gpu.data[i + 1] - cpu.data[i + 1]), Math.abs(gpu.data[i + 2] - cpu.data[i + 2]));
        sum += d;
        if (d > 8) far++;
      }
      out.push({ name, gpu: gpu.gpu, mean: sum / (cpu.data.length / 4), far: far / (cpu.data.length / 4) });
    }
    return out;
  });
  test.skip(!result, 'WebGL2 not available in this browser');
  console.log('gpu effects parity', JSON.stringify(result));
  for (const r of result!) {
    expect(r.gpu, r.name).toBe(true);
    expect(r.mean, r.name).toBeLessThan(1);
    expect(r.far, r.name).toBeLessThan(0.01);
  }
});

for (const file of ['steps.mp4', 'steps.webm']) {
  test(`decodes every frame of ${file} exactly`, async ({ page }) => {
    await boot(page, '?debug');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open…' }).click()]);
    await chooser.setFiles(new URL(`./fixtures/${file}`, import.meta.url).pathname);
    await expect(page.locator('details[data-id="source"] .info')).toContainText(`VIDEO ${file}`);
    const means = await page.evaluate(async () => {
      const app = (window as unknown as { __app: { exports: { probeFrames: (t: number[]) => Promise<number[] | null> } } }).__app;
      // the middle of each frame, plus a repeat to check frames are held between timestamps
      const times = Array.from({ length: 12 }, (_, i) => i / 12 + 1 / 24);
      return app.exports.probeFrames([...times.slice(0, 6), times[5] + 0.01, ...times.slice(6)]);
    });
    test.skip(means === null, 'WebCodecs cannot decode this codec here');
    const m = means!;
    expect(m).toHaveLength(13);
    expect(Math.abs(m[6] - m[5])).toBeLessThan(3); // same frame held
    const frames = [...m.slice(0, 6), ...m.slice(7)];
    // frame N is (N * 18) luma steps brighter: about 21 RGB levels apart
    frames.forEach((v, i) => expect(v, `frame ${i}`).toBeCloseTo(i * 21, -1.4));
    for (let i = 1; i < frames.length; i++) expect(frames[i] - frames[i - 1], `step ${i}`).toBeGreaterThan(12);
  });
}

test('the curve editor drags, adds and removes keys', async ({ page }) => {
  const errors = await boot(page, '?debug');
  const dur = await page.evaluate(() => {
    const app = (window as unknown as { __app: { duration: number; store: { update: (fn: (s: { keyframes: object }) => void, k?: string) => void } } }).__app;
    const d = app.duration;
    app.store.update((s) => {
      s.keyframes = { 'adjust.contrast': [{ t: 0, v: 0, ease: 'linear' }, { t: d, v: 0.2, ease: 'linear' }] };
    }, 'structure');
    return d;
  });
  await page.keyboard.press('k');
  const lane = page.locator('#curves canvas.lane');
  await expect(lane).toHaveCount(1);
  await expect(page.locator('#curves-toggle')).toHaveAttribute('aria-pressed', 'true');
  const box = (await lane.boundingBox())!;
  // contrast spans -1..1; the last key sits at the right edge
  const keyY = (v: number) => box.y + box.height - 6 - ((v + 1) / 2) * (box.height - 12);
  const endX = box.x + box.width - 7;
  await page.mouse.move(endX, keyY(0.2));
  await page.mouse.down();
  await page.mouse.move(endX - 4, keyY(0.7), { steps: 4 });
  await page.mouse.up();
  const keys = () =>
    page.evaluate(() => (window as unknown as { __app: { s: { keyframes: Record<string, { t: number; v: number }[]> } } }).__app.s.keyframes['adjust.contrast']);
  let k = await keys();
  expect(k).toHaveLength(2);
  expect(k[1].v).toBeGreaterThan(0.6);
  expect(k[1].v).toBeLessThan(0.8);
  expect(k[1].t).toBeLessThanOrEqual(dur);
  // double-click empty space adds a key on the curve, double-click a key removes it
  const midX = box.x + 7 + (box.width - 14) / 2;
  await page.mouse.dblclick(midX, box.y + 4);
  k = await keys();
  expect(k).toHaveLength(3);
  await page.mouse.dblclick(box.x + 7, keyY(0));
  k = await keys();
  expect(k).toHaveLength(2);
  expect(k[0].t).toBeGreaterThan(0);
  await page.keyboard.press('k');
  await expect(page.locator('#curves')).toBeHidden();
  expect(errors).toEqual([]);
});

test('the magic wand selects an area and mask edits undo', async ({ page }) => {
  const errors = await boot(page, '?debug');
  const mask = page.locator('details[data-id="mask"]');
  if (!(await mask.evaluate((el) => (el as HTMLDetailsElement).open))) await mask.locator(':scope > summary').click();
  await page.getByRole('button', { name: 'Paint mask' }).click();
  await mask.getByRole('button', { name: 'Magic wand' }).click();
  await expect(mask.getByRole('button', { name: 'Magic wand' })).toHaveAttribute('aria-pressed', 'true');
  // a new mask dithers everything; by default the wand marks pixels to keep as original
  const covered = () =>
    page.evaluate(() => {
      const m = (window as unknown as { __app: { mask: { bytes: (w: number, h: number) => Uint8Array | null } } }).__app.mask;
      const b = m.bytes(64, 40);
      return b ? b.reduce((n, v) => n + (v < 128 ? 1 : 0), 0) / b.length : 0;
    });
  const box = (await page.locator('.viewer-canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.2);
  await expect.poll(covered).toBeGreaterThan(0.01);
  const selected = await covered();
  expect(selected).toBeLessThan(0.95); // a region, not the whole frame
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(covered).toBe(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(covered).toBeCloseTo(selected, 5);
  expect(errors).toEqual([]);
});
