import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => (localStorage.clear(), localStorage.setItem('backbrush.onboarded', '1')));
  await page.reload();
  await expect(page.locator('#status')).toHaveText(/\d+×\d+ · \d+ ms/, { timeout: 30_000 });
}

async function serious(page: Page, include?: string): Promise<string[]> {
  let axe = new AxeBuilder({ page });
  if (include) axe = axe.include(include);
  const { violations } = await axe.analyze();
  return violations
    .filter((v) => process.env.AXE_ALL || v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const scheme of ['light', 'dark'] as const) {
  test(`the main screen has no serious accessibility issues (${scheme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await boot(page);
    // open every sidebar section so their controls are checked too
    for (const d of await page.locator('#sidebar details[data-id]').all()) await d.evaluate((el) => ((el as HTMLDetailsElement).open = true));
    await page.waitForTimeout(200);
    expect(await serious(page)).toEqual([]);
  });

  test(`the welcome page and walkthrough are accessible (${scheme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('#intro')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Get started' })).toBeFocused();
    expect(await serious(page, '#intro')).toEqual([]);
    await page.getByRole('button', { name: 'Get started' }).click();
    await expect(page.locator('.tour-card')).toBeVisible();
    expect(await serious(page, '.tour-card')).toEqual([]);
  });
}

test('dialogs and galleries keep focus inside and give it back', async ({ page }) => {
  await boot(page);
  const opener = page.getByRole('button', { name: 'Browse presets' });
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Presets' });
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  // focus starts on the current preset and arrow keys move across the grid
  const focusedTitle = () => page.evaluate(() => (document.activeElement as HTMLElement).title);
  const first = await focusedTitle();
  await page.keyboard.press('ArrowRight');
  expect(await focusedTitle()).not.toBe(first);
  await page.keyboard.press('ArrowLeft');
  expect(await focusedTitle()).toBe(first);
  // Tab never leaves the dialog
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-modal="true"]'))).toBe(true);
  }
  expect(await serious(page, '.gallery-panel')).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('the preview, palette and shortcuts work from the keyboard', async ({ page }) => {
  await boot(page);
  // Space on a focused button presses it instead of starting playback
  const compare = page.locator('#compare');
  await compare.focus();
  await page.keyboard.press(' ');
  await expect(compare).toHaveClass(/on/);
  await expect(page.locator('#play')).toHaveText('▶');
  // the preview pans with arrow keys
  const canvas = page.locator('.viewer-canvas');
  await expect(canvas).toHaveAttribute('aria-label', /Arrow keys pan/);
  await canvas.focus();
  const before = await canvas.screenshot();
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(async () => Buffer.compare(await canvas.screenshot(), before)).not.toBe(0);
  // Delete removes a palette colour
  const swatches = page.locator('#sidebar .swatch input');
  const n = await swatches.count();
  await swatches.first().focus();
  await page.keyboard.press('Delete');
  await expect(swatches).toHaveCount(n - 1);
  await expect(swatches.first()).toBeFocused();
  // toasts are announced
  await expect(page.locator('#toast')).toHaveAttribute('role', 'status');
});

test('toasts, overlays and menus keep readable contrast', async ({ page }) => {
  await page.goto('/?debug');
  await page.evaluate(() => (localStorage.clear(), localStorage.setItem('backbrush.onboarded', '1')));
  await page.reload();
  await expect(page.locator('#status')).toHaveText(/\d+×\d+ · \d+ ms/, { timeout: 30_000 });
  const contrast = async (include: string) => {
    const { violations } = await new AxeBuilder({ page }).withRules(['color-contrast']).include(include).analyze();
    return violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')}: ${n.any[0]?.message}`));
  };
  type Debug = { __app: { loadMedia: (f: File) => Promise<void>; presets: { copyLink: () => void } } };
  // an error toast (a file that can't be decoded) and an info toast
  await page.evaluate(() => (window as unknown as Debug).__app.loadMedia(new File(['x'], 'broken.png', { type: 'image/png' })));
  await expect(page.locator('#toast.error')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await contrast('#toast')).toEqual([]);
  await page.evaluate(() => (window as unknown as Debug).__app.presets.copyLink());
  await expect(page.locator('#toast:not(.error)')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await contrast('#toast')).toEqual([]);
  // the phone layout and its overflow menu
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'More' }).click();
  expect(await contrast('.menu')).toEqual([]);
  expect(await contrast('#topbar')).toEqual([]);
});
