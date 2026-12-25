// Every page that signs someone in, for both kinds of account (^both-sign-ins-tests): one that
// signs in with Google or GitHub, and one that uses DBA alone. Approving and confirming are in
// readiness.spec.js and reverify.spec.js; signing up and recovering with DBA alone in signup.spec.js.
import { test, expect } from '@playwright/test';
import { uniqueName, fund, signIn, separateVisitors, startEnrollment } from './helpers.js';
import { expectHelp } from './help-check.js';
import { googleSession } from './google.js';

// A stand-in may still be reading an answer when a test ends (see readiness.spec.js).
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });
separateVisitors();

const GOOGLE = { name: 'Sign in with Google or GitHub' };
/** Ways to sign in that production does not have (its Clerk application offers Google and GitHub only). */
const NOT_OFFERED = /(sign|log) ?in (with|using|by) (your |an? )?(e-?mail|password|phone|apple|microsoft|facebook|discord|magic)|password sign-?in|forgot (your )?password/i;
const PAGES = ['/', '/signup.html', '/app.html', '/recover.html', '/approve.html', '/authorize.html', '/gate.html', '/docs/accounts.html'];

const signedOut = page => page.addInitScript(() => { if (!localStorage.getItem('stub-session')) localStorage.setItem('stub-session', 'out'); });

test('Google or GitHub: signs in on the dashboard, signs in again, and signs out', async ({ page, request }) => {
  const owner = uniqueName('google-dash');
  await fund(request, owner);
  await signedOut(page); await googleSession(page, owner);
  await page.goto('/app.html');
  await expect(page.getByRole('button', GOOGLE)).toHaveAccessibleDescription(/The first time, this creates your account/);
  await expect(page.getByLabel('Local account name')).toHaveCount(0);
  await expect(page.locator('#sign-in-alternatives')).toContainText('create one with only this browser');
  await expectHelp(page);
  await page.getByRole('button', GOOGLE).click();
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await expect(page.locator('body')).toContainText('owner@example.com');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', GOOGLE)).toBeVisible();
});

test('Google or GitHub: a signed-out person signs in on the approval page and approves', async ({ page, request }) => {
  const owner = uniqueName('google-approve');
  await fund(request, owner);
  await signedOut(page); await googleSession(page, owner);
  const start = await startEnrollment(request);
  await page.goto(`/approve.html#${start.request}`);
  await page.getByRole('button', GOOGLE).click();
  await page.getByRole('button', { name: /^Approve for/ }).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
});

test('Google or GitHub: someone who lost every device is sent to sign in, not to a recovery code', async ({ page, request }) => {
  const owner = uniqueName('google-lost');
  await fund(request, owner);
  await signedOut(page); await googleSession(page, owner);
  await page.goto('/recover.html');
  await expect(page.locator('#recover-sign-in')).toContainText('you need nothing from this page');
  await expectHelp(page);
  await page.getByRole('link', { name: 'Open the dashboard to sign in' }).click();
  await page.getByRole('button', GOOGLE).click();
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
});

test('DBA alone: adds a Google or GitHub sign-in, and takes it away again', async ({ page, request }) => {
  const owner = uniqueName('link');
  await fund(request, owner);
  await signIn(page, owner);
  const popupEvent = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Use this browser as a device for the dashboard' }).click();
  const popup = await popupEvent;
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await expect(popup.getByText('You can close this window')).toBeVisible();
  await page.evaluate(() => { localStorage.removeItem('dba-local-user'); localStorage.setItem('stub-session', 'out'); });
  await googleSession(page, owner);
  // The local server has no Google or GitHub: answer as one that does, and check what the page sends.
  let linked = false; const sent = [];
  await page.route('**/api/v1/account', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), created_via: 'signup', clerk_linked: linked } }); });
  await page.route('**/api/v1/session/confirmation', route => route.fulfill({ json: { account: 'acct_x', status: 'confirmed', confirmed_until: Date.now() + 600000, max_age_minutes: 10, gates: [], sign_in: linked, first_passkey: null, ways: { google_or_github: linked, recovery_codes_left: 0, recovery_email: null } } }));
  await page.route('**/api/v1/account/clerk-link', route => {
    const r = route.request(); sent.push({ method: r.method(), by: r.headers().authorization.split(' ')[0], body: r.postDataJSON() });
    linked = r.method() === 'POST';
    return route.fulfill({ json: { clerk_linked: linked } });
  });
  await page.goto('/app.html#account');
  await page.getByRole('button', { name: 'Add a Google or GitHub sign-in' }).click();
  await expect(page.locator('#clerk-link-state')).toContainText('also opens this account');
  // The device asked, and the sign-in was only what it sent.
  expect(sent).toEqual([{ method: 'POST', by: 'DBA', body: { session_token: 'fresh' } }]);
  await expectHelp(page);
  await page.getByRole('button', { name: 'Unlink' }).click();
  await page.getByRole('button', { name: 'Unlink' }).last().click();
  await expect(page.locator('#clerk-link')).toBeVisible();
  expect(sent.at(-1)).toMatchObject({ method: 'DELETE', by: 'DBA' });
});

test('a server without Google or GitHub offers neither', async ({ page }) => {
  await page.route('**/api/public/config', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), local: false, clerk_publishable_key: null } }); });
  await page.goto('/app.html');
  await expect(page.getByText('Sign-in is being configured')).toBeVisible();
  await expect(page.getByRole('button', { name: /Google|GitHub/ })).toHaveCount(0);
  await page.goto('/recover.html');
  await expect(page.locator('#recover-code')).toBeVisible();
  await expect(page.locator('#recover-sign-in')).toHaveCount(0);
});

test('no page offers a way to sign in that production does not have', async ({ page }) => {
  await signedOut(page); await googleSession(page, uniqueName('wording'));
  for (const path of PAGES) {
    await page.goto(path); await page.waitForLoadState('networkidle');
    // textContent, so that words in collapsed sections count too.
    const said = await page.locator('main').evaluate(el => el.textContent.replace(/\s+/g, ' '));
    expect(NOT_OFFERED.exec(said)?.[0], path).toBeUndefined();
    expect(await page.locator('main input[type=password]').count(), path).toBe(0);
  }
});
