// Creating an account with only this browser and a card, then getting back in with a recovery
// code after losing the browser (task B9, done/clerk_free_accounts.md §3.2, §3.5). The local
// server has no Stripe, so the page pays through the local-only development route.
import { test, expect } from '@playwright/test';
import { separateVisitors } from './helpers.js';
import { expectHelp } from './help-check.js';

separateVisitors();

test('signs up with this browser, makes a recovery sheet, and recovers in another browser', async ({ page, browser }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Create an account' }).first().click();
  await expect(page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
  await page.getByLabel('First deposit').selectOption({ label: '$5.00' });
  await expect(page.locator('#signup-quote')).toContainText('card cost');
  await page.getByLabel('Name for this browser').fill('My laptop');
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  // Without accepting the terms the browser refuses to submit.
  await expect(page.locator('#signup-form')).toBeVisible();
  await page.getByLabel(/I accept the/).check();
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await page.getByRole('button', { name: 'Pay (local development: no card)' }).click();
  await expect(page.locator('#signup-account')).toHaveText(/^acct_[0-9A-Z]{26}$/);
  const account = await page.locator('#signup-account').textContent();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'usb', hasUserVerification: true, isUserVerified: true }
  });
  await page.getByRole('button', { name: 'Register a passkey' }).click();
  await expect(page.locator('#signup-passkey')).toContainText('Passkey registered.');

  await page.getByRole('button', { name: 'Make recovery codes' }).click();
  const sheet = await page.locator('#recovery-sheet').textContent();
  expect(sheet).toContain(`Account: ${account}`);
  const code = sheet.split('\n').find(line => /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(line));
  await page.getByRole('link', { name: 'Open the dashboard' }).click();
  await expect(page.locator('#account-strip')).toContainText('Signed in with this device');
  await page.goto('/app.html#account');
  await expect(page.locator('#account-id')).toHaveText(account);
  await expect(page.locator('#recovery-ways')).toContainText('10 recovery codes');
  await expect(page.locator('#recovery-ways')).toContainText('passkey or security key “Account passkey”');

  // The laptop is lost: a new browser recovers with the code.
  const other = await browser.newContext();
  const phone = await other.newPage();
  await phone.goto('/app.html');
  await phone.getByRole('link', { name: 'Recover your account' }).click();
  const byCode = phone.locator('#recover-code');
  await byCode.getByLabel('Account id').fill(account);
  await byCode.getByLabel('Recovery code').fill(code);
  await byCode.getByRole('button', { name: 'Recover' }).click();
  await expect(phone.locator('#recovered-account')).toHaveText(account);
  await phone.getByRole('link', { name: 'Account page' }).click();
  await expect(phone.locator('#account-id')).toHaveText(account);
  await expect(phone.locator('#recovery-ways')).toContainText('9 recovery codes');
  await other.close();
});

test('a browser nothing can confirm adds a passkey that waits 72 hours, and can cancel it', async ({ page }) => {
  await page.goto('/signup.html');
  await page.getByLabel('Name for this browser').fill('Only browser');
  await page.getByLabel(/I accept the/).check();
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await page.getByRole('button', { name: 'Pay (local development: no card)' }).click();
  await expect(page.locator('#signup-account')).toHaveText(/^acct_/);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'usb', hasUserVerification: true, isUserVerified: true } });

  // Only the refusal is made up (the ten minutes after paying have not passed); the rest is real.
  await page.route('**/api/v1/gates', route => route.request().method() === 'POST' && !route.request().postDataJSON().delayed
    ? route.fulfill({ status: 403, json: { error: 'To change your gates, confirm it is you first', code: 'reverification_required' } }) : route.fallback());
  await page.goto('/app.html#gates');
  await page.getByRole('button', { name: 'Add authenticator app' }).click();
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  const help = page.locator('#reverify-no-gate');
  await expect(help).toContainText('starts only after 72 hours');
  await expect(help).toContainText('gates:write');
  for (const answer of ['Why wait?', 'When does it start?', 'What works meanwhile?', 'What cancels it?', 'Will you wait again?']) await expect(help.locator('#first-passkey-reasons')).toContainText(answer);
  await expect(help.getByRole('link', { name: 'More about the wait' })).toHaveAttribute('href', '/docs/accounts.html#first-passkey');
  await expectHelp(page);
  await help.getByRole('button', { name: 'Add a passkey that starts in 72 hours' }).click();
  await expect(page.locator('#first-passkey')).toContainText('Passkey added.');

  // Every dashboard page warns until it starts, and cancelling needs no confirmation.
  await page.goto('/app.html#account'); await page.reload();
  const warning = page.locator('#first-passkey-warning');
  await expect(warning).toContainText('Your passkey starts on');
  await expect(warning).toContainText('“Account passkey” was added from this browser on');
  await expect(warning).not.toContainText('about to get control');
  // In any other browser it is an alarm that names the one that added it. (A nonce challenge, which
  // the page answers by asking again, goes through as it is.)
  const other = async route => { const response = await route.fetch(); const json = await response.json(); await route.fulfill({ response, json: json.first_passkey ? { ...json, first_passkey: { ...json.first_passkey, added_by: { ...json.first_passkey.added_by, cid: 'cred_other' } } } : json }); };
  await page.route(url => url.pathname === '/api/v1/account', other);
  await page.reload();
  await expect(warning).toContainText('A passkey is about to get control of this account.');
  await expect(warning).toContainText('was added by the browser “Only browser” on');
  await page.unrouteAll({ behavior: 'wait' });
  await page.reload();
  await expect(warning).toContainText('Your passkey starts on');
  await expect(page.locator('#first-passkey-warning').locator('..').getByRole('link', { name: 'What this means, and whether to cancel' })).toHaveAttribute('href', '/docs/accounts.html#first-passkey-warning');
  await expect(page.locator('#account-id')).toBeVisible();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Cancel passkey' }).click();
  await page.getByRole('button', { name: 'Yes, cancel passkey' }).click();
  await expect(page.locator('#flash')).toContainText('that passkey will not start');
  await expect(page.locator('#first-passkey-warning')).toHaveCount(0);

  // The warning's link leads to answers.
  await page.goto('/docs/accounts.html#first-passkey-warning');
  await expect(page.locator('#first-passkey-warning')).toBeInViewport();
  for (const question of ['What does it mean?', 'How did it happen?', 'Should you cancel it?', 'What happens if you cancel?', 'What happens if you do nothing?']) await expect(page.getByText(question, { exact: true })).toBeVisible();
});
