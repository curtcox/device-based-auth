// Every way into an account that exists, from a second browser with nothing in it: each ends in the
// same account (^md-join-tests). Reading a code with a signed-in device is in pairing.spec.js, an
// app through the SDK in enrollment.spec.js; the command line and the server's side of the emailed
// link in packages/cli/account.test.js and src/email-recovery.test.js.
import { test, expect } from './test.js';
import { asLocal, becomeDashboardDevice, fund, passkeysIn, registerPasskey, separateVisitors, signIn, uniqueName, sendsEmail } from './helpers.js';
import { googleSession } from './google.js';

separateVisitors();

const recoverWith = async (page, form, fields, button) => {
  await page.goto('/recover.html');
  for (const [label, value] of Object.entries(fields)) await page.locator(form).getByLabel(label).fill(value);
  await page.locator(form).getByRole('button', { name: button }).click();
};
const recoveryCode = async (request, owner) => (await (await request.post('/api/v1/settings/recovery-codes', { headers: asLocal(owner) })).json()).codes[0];
const providerWay = provider => async ({ second, owner }) => {
  await second.addInitScript(() => { if (!localStorage.getItem('stub-session')) localStorage.setItem('stub-session', 'out'); });
  await googleSession(second, owner, { provider });
  await second.goto('/app.html');
  await second.getByRole('button', { name: 'Sign in with Google or GitHub' }).click();
};

/** name: { first: what the account's own browser does before, enter: how the second browser gets in }. */
const WAYS = {
  Google: { enter: providerWay('google') },
  GitHub: { enter: providerWay('github') },
  'a passkey that the second browser has too': {
    first: page => registerPasskey(page, 'Phone passkey'),
    enter: async ({ second, owner, page }) => {
      await recoverWith(second, '#recover-gate', { 'Account id': owner }, 'Ask for approval');
      const number = await second.locator('#recover-number').textContent();
      const approval = await second.context().newPage();
      await passkeysIn(approval, page);
      await approval.goto(await second.getByRole('link', { name: 'Approve with a passkey or security key' }).getAttribute('href'));
      await approval.locator('#gate-number-input').fill(number);
      await approval.getByRole('button', { name: 'Approve with security key' }).click();
      await expect(approval.locator('#gate-root')).toContainText('Approved. Thank you.');
    }
  },
  'a recovery code': {
    enter: async ({ second, owner, request }) => recoverWith(second, '#recover-code', { 'Account id': owner, 'Recovery code': await recoveryCode(request, owner) }, 'Recover')
  },
  // The wait is 72 hours, and the local server sends no email: the server's answers are timed here,
  // around a credential it really issued for this browser's key.
  'a verified email address, after its wait': {
    enter: async ({ second, owner, request }) => {
      const code = await recoveryCode(request, owner);
      await sendsEmail(second);
      let recovered; let stage = 'waiting_for_link';
      await second.route('**/api/v1/recover', async route => {
        const { request: signed, via, email } = route.request().postDataJSON();
        expect({ via, email }).toEqual({ via: 'email', email: 'owner@example.com' });
        recovered = await (await request.post('/api/v1/recover', { data: { via: 'code', account: owner, code, request: signed } })).json();
        await route.fulfill({ json: { status: 'pending', stage, ticket: 'rcv_test', wait_hours: 72, complete_url: new URL('/api/v1/recover/complete', second.url()).href, interval: 1 } });
      });
      await second.route('**/api/v1/recover/complete', route => route.fulfill({ json: stage === 'over' ? recovered : { status: 'pending', stage, interval: 1, ...(stage === 'waiting' ? { ready_at: Date.now() + 72 * 3600000 } : {}) } }));
      await recoverWith(second, '#recover-email', { 'Email address': 'owner@example.com' }, 'Email me a link');
      await expect(second.locator('#recover-status')).toContainText('Waiting for the emailed link');
      stage = 'waiting';
      await expect(second.locator('#recover-status')).toContainText('The link was used. This browser gets in at');
      // The person closes the page and comes back when the wait is over.
      await second.goto('/pricing.html');
      stage = 'over';
      await second.goto('/recover.html');
    }
  }
};

for (const [way, { first, enter }] of Object.entries(WAYS)) test(`a second browser joins the account with ${way}`, async ({ page, browser, request }, testInfo) => {
  const owner = uniqueName('join');
  await fund(request, owner);
  await (first ? signIn : becomeDashboardDevice)(page, owner);
  await first?.(page);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'CF-Connecting-IP': `2001:db8:a::${(testInfo.workerIndex + 1).toString(16)}:${(testInfo.repeatEachIndex + 1).toString(16)}` } });
  const second = await context.newPage();
  await enter({ second, owner, request, page });
  await expect(second.locator('#recovered-account, #account-strip').first()).toBeVisible({ timeout: 15_000 });
  await second.goto('/app.html#account');
  await expect(second.locator('#account-id')).toHaveText(owner);
  await second.unrouteAll({ behavior: 'ignoreErrors' });
  await context.close();
});
