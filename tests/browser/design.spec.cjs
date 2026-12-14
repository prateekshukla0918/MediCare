const { test, expect } = require('@playwright/test');
const { AxeBuilder } = require('@axe-core/playwright');

const origin = 'http://localhost:13100';
const paths = {
  public: ['/', '/doctors', '/auth?mode=login', '/auth?mode=register', '/how-it-works', '/about'],
  patient: ['/patient/dashboard', '/patient/appointments', '/patient/records', '/patient/prescriptions', '/patient/follow-ups', '/patient/profile'],
  doctor: ['/doctor/dashboard', '/doctor/calendar', '/doctor/patients', '/doctor/prescriptions', '/doctor/availability', '/doctor/profile'],
  admin: ['/admin/overview', '/admin/verification', '/admin/users', '/admin/appointments', '/admin/analytics', '/admin/audit-logs'],
};
const audited = new Set(['/', '/doctors', '/auth?mode=login', '/auth?mode=register', '/patient/dashboard', '/patient/profile',
  '/doctor/calendar', '/doctor/patients', '/admin/overview', '/admin/analytics']);

test('responsive routes and representative WCAG AA scans', async ({ browser }) => {
  test.setTimeout(100000);
  const pages = {};
  const contexts = [];
  const overflow = [];
  const accessibility = [];
  try {
    for (const role of Object.keys(paths)) {
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      contexts.push(context);
      const page = await context.newPage();
      pages[role] = page;
      if (role === 'public') continue;
      await page.goto(`${origin}/auth?mode=login`);
      await page.locator('input[type=email]').fill(`${role}@example.test`);
      await page.locator('input[type=password]').fill('synthetic-browser-fixture');
      await page.locator('form').getByRole('button', { name: 'Sign In' }).click();
      await expect(page).toHaveURL(`${origin}/`);
    }
    const directory = await (await pages.public.request.get(`${origin}/api/doctors`)).json();
    const booking = await pages.patient.evaluate(async (doctorId) => {
      const date = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
      const result = await fetch('/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doctorId, dateTime: `${date}T09:00:00Z` }) });
      if (!result.ok) throw new Error(`Design fixture booking failed with ${result.status}`);
      return (await result.json()).appointment;
    }, directory.doctors[0].id);
    const routes = { ...paths,
      public: [...paths.public, `/doctors/${directory.doctors[0].id}`],
      doctor: [...paths.doctor, `/doctor/patients/${booking.patientId}`, `/consultation/${booking.id}`],
    };

    for (const width of [390, 768, 1024, 1440]) {
      for (const [role, rolePaths] of Object.entries(routes)) {
        const page = pages[role];
        await page.setViewportSize({ width, height: 900 });
        for (const path of rolePaths) {
          await page.goto(`${origin}${path}`);
          await expect(page.locator('main h1').first()).toBeVisible();
          await page.evaluate(() => document.fonts.ready.then(() => true));
          const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          if (extra > 1) overflow.push({ width, path: path.replace(/\/[\w-]{16,}$/, '/:id'), extra });
          if (width === 1440 && audited.has(path)) {
            const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
            accessibility.push(...results.violations.map(({ id, nodes }) => ({ path, id, targets: nodes.flatMap(({ target }) => target) })));
          }
        }
      }
    }
    expect.soft(overflow, 'document-level horizontal overflow').toEqual([]);
    expect.soft(accessibility, 'automated accessibility violations').toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('mobile navigation has visible focus and supports Escape', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  const navigation = page.getByRole('button', { name: 'Navigation' });
  await navigation.focus();
  await page.keyboard.press('Enter');
  await expect(navigation).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Find a doctor' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(navigation).toHaveAttribute('aria-expanded', 'false');
  await expect(navigation).toBeFocused();
});
