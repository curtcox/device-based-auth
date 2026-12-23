// What a decision needs is said before it is asked for (^approve-readiness), for an account with a
// Google or GitHub sign-in and for one that uses DBA alone.
import { test, expect } from '@playwright/test';
import { uniqueName, fund, signIn, asLocal, separateVisitors, startEnrollment } from './helpers.js';
import { expectHelp } from './help-check.js';
import { googleSession } from './google.js';

// Route handlers that read a real response (route.fetch, then response.json()) can still be running
// when a test ends; Playwright then disposes the response and the handler fails the run afterwards.
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

separateVisitors();

const ADMIN = { name: 'Admin box', aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:audiences:write'] }, { actions: ['dba:credentials:read'] }] };
const approveButton = page => page.getByRole('button', { name: /^Approve for/ });

/** Make this browser the owner's dashboard device and forget the local sign-in. */
async function becomeDashboardDevice(page, owner) {
  await signIn(page, owner);
  await makeDevice(page);
}
async function makeDevice(page) {
  const popupEvent = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Use this browser as a device for the dashboard' }).click();
  const popup = await popupEvent;
  await approveButton(popup).click();
  await expect(popup.getByText('You can close this window')).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('dba-local-user'));
}

test('Google or GitHub: approving asks to sign in again first, and keeps the request and its edits', async ({ page, request }) => {
  const owner = uniqueName('google');
  await fund(request, owner);
  await googleSession(page, owner);
  const start = await startEnrollment(request, ADMIN);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#readiness')).toContainText('Your last sign-in was more than 10 minutes ago.');
  await expect(page.locator('#approve-root')).not.toContainText('72 hours');
  await expect(approveButton(page)).toBeHidden();
  await expectHelp(page);
  await page.getByLabel('Device name').fill('Admin box (renamed)');
  await page.getByRole('button', { name: 'Sign in again' }).click();
  await page.getByRole('button', { name: 'Sign in with Google or GitHub' }).click();
  await expect(page.getByLabel('Device name')).toHaveValue('Admin box (renamed)');
  await expect(page.locator('#readiness')).toHaveCount(0);
  await approveButton(page).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
});

test('Google or GitHub: connecting an app asks to sign in again before offering Allow', async ({ page, request, baseURL }) => {
  const owner = uniqueName('google-app');
  await fund(request, owner);
  await googleSession(page, owner);
  const redirect = 'https://agent.example/oauth/callback';
  await page.route('https://agent.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back' }));
  const registered = await (await request.post('/oauth/register', { data: { client_name: 'Helpful Agent', redirect_uris: [redirect] } })).json();
  await page.goto(`/authorize.html?${new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', state: 'st', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', resource: `${new URL(baseURL).origin}/mcp`, scope: 'credentials:read' })}`);
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Allow / })).toBeHidden();
  await page.getByRole('button', { name: 'Sign in again' }).click();
  await page.getByRole('button', { name: 'Sign in with Google or GitHub' }).click();
  await page.getByRole('button', { name: /^Allow / }).click();
  await page.waitForURL(url => url.hostname === 'agent.example');
});

for (const redirects of [false, true]) test(`a device browser confirms with Google or GitHub in place${redirects ? ', also when signing in leaves the page' : ''}`, async ({ page, request }) => {
  const owner = uniqueName('device-google');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner);
  await googleSession(page, owner, { redirects });
  // The local server has no Google or GitHub: answer as one that does, and check what the page sends.
  let confirmed = false;
  const confirmation = () => ({ status: confirmed ? 'confirmed' : 'sign_in_here', confirmed_until: confirmed ? Date.now() + 600000 : null, max_age_minutes: 10, gates: [], sign_in: true, first_passkey: null, ways: { google_or_github: true, recovery_codes_left: 0, recovery_email: null } });
  await page.route('**/api/v1/session/reverify', async route => {
    expect(route.request().headers().authorization).toMatch(/^DBA /);
    confirmed = route.request().postDataJSON().session_token === 'fresh';
    await route.fulfill(confirmed ? { json: { status: 'reverified' } } : { status: 403, json: { code: 'other_account_sign_in', error: 'That Google or GitHub sign-in does not open this account' } });
  });
  await page.route('**/api/v1/enrollments/readiness', async route => { const response = await route.fetch(); const json = await response.json(); await route.fulfill({ response, json: json.confirmation ? { ...json, ready: confirmed, needs: confirmed ? [] : [{ need: 'confirmation' }], confirmation: confirmation() } : json }); });
  await page.route('**/api/v1/enrollments/approve', async route => { const response = await route.fetch({ headers: { ...route.request().headers(), authorization: confirmed ? asLocal(owner).Authorization : route.request().headers().authorization } }); await route.fulfill({ response }); });
  const start = await startEnrollment(request, ADMIN);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#readiness')).toContainText('This browser stays signed in as your device');
  await expect(page.locator('#readiness')).not.toContainText('private window');
  await expect(page.locator('#readiness')).not.toContainText('72 hours');
  await expectHelp(page);
  await page.getByLabel('Device name').fill('Admin box (renamed)');
  await page.getByRole('button', { name: 'Confirm with Google or GitHub' }).click();
  await expect(page.locator('#readiness-done')).toContainText('You confirmed it is you');
  await expect(page.getByLabel('Device name')).toHaveValue('Admin box (renamed)');
  // The sign-in was only proof: it is ended, and the browser is still a device.
  expect(await page.evaluate(() => localStorage.getItem('stub-session'))).toBe('out');
  await expect(page.locator('#approve-root')).toContainText('Signed in as This browser');
  await approveButton(page).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
});

test('a device browser with no gate is sent to another window, and sees the decision made there', async ({ page, request, browser }) => {
  const owner = uniqueName('elsewhere');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner);
  const start = await startEnrollment(request, ADMIN);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#finish-elsewhere')).toContainText('sign in with the Google or GitHub account');
  await expect(page.locator('#readiness')).not.toContainText('72 hours');
  await expect(approveButton(page)).toBeHidden();
  await expectHelp(page);
  const other = await (await browser.newContext()).newPage();
  await signIn(other, owner);
  await other.goto(`/approve.html#${start.request}`);
  await approveButton(other).click();
  await expect(other.getByText('Approved — the device will pick up its credential')).toBeVisible();
  await other.context().close();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#decided-elsewhere')).toContainText('already approved');
  await expect(approveButton(page)).toHaveCount(0);
});

test('DBA alone: a passkey still waiting is explained before anything is pressed, with what to do about this request', async ({ page, request }) => {
  const owner = uniqueName('alone');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner);
  const active_at = Date.now() + 70 * 3600000;
  const first_passkey = { gate: 'gate_x', label: 'Account passkey', requested_at: active_at - 72 * 3600000, active_at };
  await page.route('**/api/v1/account', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), created_via: 'signup', clerk_linked: false, first_passkey } }); });
  await page.route('**/api/v1/enrollments/readiness', async route => { const response = await route.fetch(); const json = await response.json(); await route.fulfill({ response, json: { ...json, ...(json.confirmation ? { confirmation: { ...json.confirmation, status: 'waiting', first_passkey, ways: { google_or_github: false, recovery_codes_left: 0, recovery_email: null } } } : {}) } }); });
  const start = await startEnrollment(request, ADMIN);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#first-passkey-wait')).toContainText('“Account passkey” is waiting and starts on');
  await expect(page.locator('#request-ends-first')).toContainText('have the device or app ask again');
  await expect(page.locator('#readiness')).not.toContainText('Google or GitHub account that opens');
  await expect(approveButton(page)).toBeHidden();
  await expectHelp(page);
  // Narrowed to what needs no confirmation, the request can be approved now.
  await page.getByLabel('Grants (JSON)').fill(JSON.stringify([{ actions: ['dba:credentials:read'] }]));
  await page.getByLabel('Lifetime').fill('12');
  await page.getByLabel('Unit').selectOption('hours');
  await expect(page.locator('#readiness')).toHaveCount(0);
  await approveButton(page).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
});

test('DBA alone: adding a Google or GitHub sign-in is offered only once it is you', async ({ page, request }) => {
  const owner = uniqueName('link-later');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner);
  const active_at = Date.now() + 70 * 3600000;
  const first_passkey = { gate: 'gate_x', label: 'Account passkey', requested_at: active_at - 72 * 3600000, active_at };
  const ways = { google_or_github: false, recovery_codes_left: 0, recovery_email: null };
  let state = { status: 'waiting', confirmed_until: null, first_passkey };
  await page.route('**/api/public/config', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), clerk_publishable_key: 'pk_test_stub' } }); });
  await page.route('**/api/v1/account', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), created_via: 'signup', clerk_linked: false, first_passkey } }); });
  await page.route('**/api/v1/session/confirmation', route => route.fulfill({ json: { account: 'acct_x', max_age_minutes: 10, gates: [], sign_in: false, ways, ...state } }));
  await page.goto('/app.html#account');
  const starts = await page.evaluate(at => new Date(at).toLocaleString(), active_at);
  await expect(page.locator('#clerk-link-step')).toContainText(`“Account passkey” starts, on ${starts}`);
  await expect(page.locator('#clerk-link')).toHaveCount(0);
  await expectHelp(page);
  state = { status: 'confirmed', confirmed_until: Date.now() + 600000, first_passkey: null };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#clerk-link')).toBeEnabled();
  await expectHelp(page);
});

test('a check that lands while approving does not replace the outcome', async ({ page, request }) => {
  const owner = uniqueName('race');
  await fund(request, owner);
  await signIn(page, owner);
  const start = await startEnrollment(request, ADMIN);
  await page.goto(`/approve.html#${start.request}`);
  await expect(approveButton(page)).toBeVisible();
  // The decision reaches the server, then the window comes to the front before the answer is back.
  await page.route('**/api/v1/enrollments/approve', async route => {
    const response = await route.fetch();
    const checked = page.waitForResponse(r => r.url().endsWith('/enrollments/readiness'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect((await checked).status()).toBe(409);
    await route.fulfill({ response });
  });
  await approveButton(page).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
});

test('the Account page says whether this browser can confirm it is you', async ({ page, request }) => {
  const owner = uniqueName('status');
  await fund(request, owner);
  await signIn(page, owner);
  await page.goto('/app.html#account');
  await expect(page.locator('#confirmation-lead')).toContainText('counts as confirmed');
  await makeDevice(page);
  await page.reload();
  await expect(page.locator('#confirmation-lead')).toContainText('Not ready: nothing set up can confirm this browser');
  await expectHelp(page);
});

test('a request for one account names it, and keeps itself and its edits while the browser switches', async ({ page, request }) => {
  const [needed, other] = [uniqueName('needed'), uniqueName('other')];
  await fund(request, needed); await fund(request, other);
  const start = await startEnrollment(request, { account: needed, name: 'Build box' });
  // Signed out, the page says which account to sign in to.
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#approve-sign-in')).toContainText(`Only account ${needed} can approve it`);
  await page.getByLabel('Local account name').fill(other);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#readiness')).toContainText(`Only account ${needed} can approve it, and this browser is signed in to ${other}.`);
  await expect(approveButton(page)).toBeHidden();
  await expectHelp(page);
  await page.getByLabel('Device name').fill('Build box (renamed)');
  await page.getByRole('button', { name: 'Switch account' }).click();
  await page.getByLabel('Local account name').fill(needed);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#readiness')).toHaveCount(0);
  await expect(page.getByLabel('Device name')).toHaveValue('Build box (renamed)');
  await approveButton(page).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
});

test('a browser that is a device of another account is not signed out, which would revoke it', async ({ page, request }) => {
  const [needed, other] = [uniqueName('needed'), uniqueName('device')];
  await fund(request, other);
  await becomeDashboardDevice(page, other);
  const start = await startEnrollment(request, { account: needed });
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#readiness')).toContainText('signing out here would revoke it');
  await expect(page.getByRole('button', { name: 'Copy this request’s link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch account' })).toHaveCount(0);
  await expectHelp(page);
});
