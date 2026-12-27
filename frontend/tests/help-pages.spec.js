// Help on the dashboard's sign-in screen and the public pages: sign-up, recovery, email links,
// books, landing and pricing (frontend/js/help.js). Each state a visitor can reach is checked.
import { test, expect } from './test.js';
import { separateVisitors, sendsEmail } from './helpers.js';
import { expectHelp } from './help-check.js';

separateVisitors();

test('the dashboard sign-in screen explains its field and button', async ({ page }) => {
  await page.goto('/app.html');
  await expect(page.getByLabel('Local account name')).toHaveAccessibleDescription(/Each name is its own account/);
  await expectHelp(page);
});

test('sign-up explains the payment, the waiting payment and the recovery setup', async ({ page }) => {
  await page.goto('/signup.html');
  await expect(page.locator('#signup-quote')).toContainText('card cost');
  await expect(page.getByLabel('First deposit')).toHaveAccessibleDescription(/credit your account starts with/);
  await expectHelp(page);
  await page.getByLabel(/I accept the/).check();
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await expect(page.getByRole('button', { name: 'Pay (local development: no card)' })).toBeVisible();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Pay (local development: no card)' }).click();
  await expect(page.locator('#signup-account')).toHaveText(/^acct_/);
  await expect(page.getByRole('button', { name: 'Accept having no way back' })).toHaveAccessibleDescription(/the account and its balance are gone for good/);
  await expectHelp(page);
});

test('recovery explains each way back in and the wait', async ({ page }) => {
  await sendsEmail(page);
  await page.route('**/api/v1/recover', route => route.fulfill({ json: { status: 'pending', stage: 'waiting_for_link', ticket: 'rcv_test', wait_hours: 72, complete_url: new URL('/api/v1/recover/complete', page.url()).href, interval: 60 } }));
  await page.goto('/recover.html');
  await expect(page.locator('#recover-code')).toBeVisible();
  await expectHelp(page);
  const byEmail = page.locator('#recover-email');
  await byEmail.getByLabel('Email address').fill(`nobody-${crypto.randomUUID().slice(0, 8)}@example.com`);
  await byEmail.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('button', { name: 'Try another way' })).toBeVisible();
  await expectHelp(page);
});

test('the email link page explains both kinds of link before anything happens', async ({ page }) => {
  await page.goto('/email-link.html');
  await expect(page.locator('#email-link-root')).toContainText('needs the link');
  await expectHelp(page);
  for (const [token, button] of [['emv_example', 'Confirm this address'], ['erl_example', 'Yes, recover my account']]) {
    await page.goto(`/email-link.html#${token}`);
    await page.reload();
    await expect(page.getByRole('button', { name: button })).toBeVisible();
    await expectHelp(page);
  }
});

test('the pricing calculator explains its fields; books and landing have no unexplained controls', async ({ page }) => {
  await page.goto('/pricing.html');
  await expect(page.locator('#calculator-total')).toBeVisible();
  await expect(page.getByLabel('Devices')).toHaveAccessibleDescription(/renews on its own/);
  await expectHelp(page);
  // Prose pages without fields or buttons: their lead paragraph says what they are for.
  for (const path of ['/books.html', '/']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expectHelp(page, { intro: false });
  }
});

test('the help fits a phone screen on these pages', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/app.html', '/signup.html', '/recover.html', '/email-link.html#erl_example', '/pricing.html']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main .page-intro').first()).toBeVisible();
    if (process.env.HELP_SHOTS) await page.screenshot({ path: `${process.env.HELP_SHOTS}/${path.replace(/\W+/g, '_')}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true);
  }
});
