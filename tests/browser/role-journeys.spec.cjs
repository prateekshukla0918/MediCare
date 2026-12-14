const { test, expect } = require('@playwright/test');

const roles = [
  { role: 'patient', home: '/patient/dashboard', feature: '/patient/appointments', heading: 'My Appointments' },
  { role: 'doctor', home: '/doctor/dashboard', feature: '/doctor/calendar', heading: 'Appointment Calendar' },
  { role: 'admin', home: '/admin/overview', feature: '/admin/analytics', heading: 'Platform Operational Analytics' },
];

for (const { role, home, feature, heading } of roles) {
  test(`${role} can sign in, reload and open their workspace`, async ({ page }) => {
    await page.goto(feature);
    await expect(page).toHaveURL(/\/auth\?mode=login/);
    await page.locator('input[type=email]').fill(`${role}@example.test`);
    await page.locator('input[type=password]').fill('synthetic-browser-fixture');
    await page.locator('form').getByRole('button', { name: 'Sign In' }).click();
    await expect(page).toHaveURL('/');
    await page.goto(home);
    await expect(page).toHaveURL(home);
    await page.goto(feature);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    const cookie = (await page.context().cookies()).find((entry) => entry.name === 'mediconnect_session');
    expect(cookie?.httpOnly).toBe(true);
  });
}

async function patientSignIn(page) {
  await page.goto('/auth?mode=login');
  await page.locator('input[type=email]').fill('patient@example.test');
  await page.locator('input[type=password]').fill('synthetic-browser-fixture');
  await page.locator('form').getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL('/');
}

for (const [source, offset, button] of [
  ['directory', 3, /Confirm & Book Appointment/],
  ['profile', 4, /Confirm Booking/],
]) {
  test(`patient can book from the doctor ${source}`, async ({ page }) => {
    await patientSignIn(page);
    await page.goto('/doctors');
    if (source === 'directory') {
      await page.getByRole('button', { name: 'Book Consult' }).click();
    } else {
      const list = await (await page.request.get('/api/doctors')).json();
      await page.goto(`/doctors/${list.doctors[0].id}`);
    }
    const date = new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    await page.locator('input[type=date]').fill(date);
    await page.getByRole('button', { name: '09:00', exact: true }).click();
    await page.getByRole('button', { name: button }).click();
    await expect(page).toHaveURL('/patient/appointments');
    await expect(page.getByText('Fixture DOCTOR').first()).toBeVisible();
  });
}

test('patient profile edits persist and invalid submissions remain editable', async ({ page }) => {
  await patientSignIn(page);
  await page.goto('/patient/profile');
  await page.locator('input[name=phone]').fill('invalid');
  await page.getByRole('button', { name: 'Update Profile Details' }).click();
  await expect(page.getByRole('alert')).toContainText('Phone number');
  await page.locator('input[name=name]').fill('Updated Browser Fixture');
  await page.locator('input[name=phone]').fill('+1 555 0101');
  await page.locator('input[name=dob]').fill('1994-02-14');
  await page.getByRole('button', { name: 'Update Profile Details' }).click();
  await expect(page.getByText('Profile information updated successfully.')).toBeVisible();
  await page.reload();
  await expect(page.locator('input[name=name]')).toHaveValue('Updated Browser Fixture');
  await expect(page.locator('input[name=phone]')).toHaveValue('+1 555 0101');
  await expect(page.locator('input[name=dob]')).toHaveValue('1994-02-14');
});

test('patient can move a booking and cancel the new slot', async ({ page }) => {
  await patientSignIn(page);
  const date = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const original = date(18);
  const next = date(19);
  const directory = await (await page.request.get('/api/doctors')).json();
  const created = await page.evaluate(async ({ doctorId, original }) => {
    const response = await fetch('/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doctorId, dateTime: `${original}T09:00:00Z` }) });
    if (!response.ok) throw new Error(`Could not arrange reschedule fixture (${response.status})`);
    return (await response.json()).appointment;
  }, { doctorId: directory.doctors[0].id, original });
  await page.goto('/patient/appointments');
  const item = page.getByRole('article').filter({ hasText: created.referenceId });
  await item.getByRole('button', { name: 'Reschedule' }).click();
  const reschedule = page.getByRole('dialog', { name: /Reschedule with/ });
  await reschedule.getByLabel('New Date').fill(next);
  // The disposable clinic has a 30-minute appointment and a 10-minute buffer.
  await reschedule.getByRole('button', { name: '09:40', exact: true }).click();
  const updated = page.waitForResponse((response) => response.url().endsWith('/reschedule'));
  await reschedule.getByRole('button', { name: 'Confirm Reschedule' }).click();
  const updateResponse = await updated;
  expect(updateResponse.ok()).toBe(true);
  expect((await updateResponse.json()).appointment.dateTime).toBe(`${next}T09:40:00.000Z`);
  await expect(reschedule).not.toBeVisible();
  await item.getByRole('button', { name: 'Cancel', exact: true }).click();
  const cancel = page.getByRole('dialog', { name: 'Cancel Appointment' });
  await cancel.getByLabel('Reason for Cancellation').fill('Synthetic schedule change');
  await cancel.getByRole('button', { name: 'Cancel Appointment' }).click();
  await expect(cancel).not.toBeVisible();
  await page.getByRole('button', { name: 'Cancelled & Past' }).click();
  await expect(item).toContainText('Cancelled');
});
