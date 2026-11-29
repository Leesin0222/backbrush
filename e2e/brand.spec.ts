import { expect, test, type Page } from '@playwright/test';

async function boot(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await page.evaluate(() => (localStorage.clear(), localStorage.setItem('backbrush.onboarded', '1')));
  await page.reload();
  await expect(page.locator('#status')).toHaveText(/\d+×\d+ · \d+ ms/, { timeout: 30_000 });
  return errors;
}

const loaded = (page: Page, selector: string) =>
  page.locator(selector).evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0);

test('Bayer appears in the top bar and the drop zone, and the loading cover clears', async ({ page }) => {
  const errors = await boot(page);
  await expect.poll(() => loaded(page, '.brand img.bayer')).toBe(true);
  await expect.poll(() => loaded(page, '#drop img.bayer')).toBe(true);
  await expect(page.locator('#busy')).toBeHidden();
  // the link icons point at real files
  for (const href of await page.locator('link[rel~="icon"], link[rel="apple-touch-icon"]').evaluateAll((ls) => ls.map((l) => (l as HTMLLinkElement).href))) {
    expect((await page.request.get(href)).ok(), href).toBe(true);
  }
  expect(errors).toEqual([]);
});

test('a finished export shows a happy Bayer', async ({ page }) => {
  await boot(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export', exact: true }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.(png|gif|mp4|webm)$/);
  await expect(page.locator('#toast.with-bayer img[data-pose="happy"]')).toBeVisible();
});

test('going offline shows a sleeping Bayer', async ({ page, context }) => {
  await boot(page);
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.locator('#toast img[data-pose="sleep"]')).toBeAttached();
  await expect(page.locator('#toast')).toContainText('offline');
  await context.setOffline(false);
});
