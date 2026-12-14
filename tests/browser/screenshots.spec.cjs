const { test, expect } = require('@playwright/test');
const { mkdir } = require('node:fs/promises');
const { resolve } = require('node:path');

const destination = process.env.MEDICONNECT_SCREENSHOTS;

test('capture the public site and synthetic workspaces', async ({ browser }) => {
  test.skip(!destination, 'Set MEDICONNECT_SCREENSHOTS to collect portfolio images');
  const directory = resolve(destination);
  await mkdir(directory, { recursive: true });
  const publicPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await publicPage.goto('http://localhost:13100/');
  await expect(publicPage.locator('main h1').first()).toBeVisible();
  await publicPage.screenshot({ path: resolve(directory, 'home.png'), animations: 'disabled' });
  await publicPage.setViewportSize({ width: 390, height: 844 });
  await publicPage.screenshot({ path: resolve(directory, 'home-mobile.png'), animations: 'disabled' });
  await publicPage.close();

  for (const [role, route] of [['patient', 'patient/dashboard'], ['doctor', 'doctor/dashboard'], ['admin', 'admin/overview']]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    try {
      await page.goto('http://localhost:13100/auth?mode=login');
      await page.locator('input[type=email]').fill(`${role}@example.test`);
      await page.locator('input[type=password]').fill('synthetic-browser-fixture');
      await page.locator('form').getByRole('button', { name: 'Sign In' }).click();
      await expect(page).toHaveURL('http://localhost:13100/');
      await page.goto(`http://localhost:13100/${route}`, { waitUntil: 'networkidle' });
      await expect(page.locator('main h1').first()).toBeVisible();
      await page.screenshot({ path: resolve(directory, `${role}.png`), animations: 'disabled' });
    } finally {
      await page.close();
    }
  }
});
