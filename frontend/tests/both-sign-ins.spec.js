// Every page that signs someone in, for both kinds of account (^both-sign-ins-tests): one that
// signs in with Google or GitHub, and one that uses DBA alone. Approving and confirming are in
// readiness.spec.js and reverify.spec.js; signing up and recovering with DBA alone in signup.spec.js.
import { test, expect } from '@playwright/test';
import { becomeDashboardDevice, uniqueName, fund, separateVisitors, startEnrollment } from './helpers.js';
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
  await expect(page.getByRole('button', GOOGLE)).toHaveAccessibleDescription(/you are asked before one is created/);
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

for (const redirects of [false, true]) test(`DBA alone: adds a Google and a GitHub sign-in, and takes one away${redirects ? ', when signing in leaves the page' : ''}`, async ({ page, request }) => {
  const owner = uniqueName('link');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner);
  await page.evaluate(() => localStorage.setItem('stub-session', 'out'));
  await googleSession(page, owner, { redirects });
  // The local server has no Google or GitHub: answer as one that does, and check what the page sends.
  const known = [{ id: 'user_g', accounts: [{ provider: 'google', name: 'me@gmail.com' }] }, { id: 'user_h', accounts: [{ provider: 'github', name: 'me-hub' }] }];
  let items = []; const sent = [];
  await page.route('**/api/v1/account/clerk-link**', route => {
    const r = route.request(); const path = new URL(r.url()).pathname;
    if (r.method() === 'GET') return route.fulfill({ json: { items } });
    sent.push({ method: r.method(), by: r.headers().authorization.split(' ')[0], ...(r.method() === 'POST' ? { body: r.postDataJSON() } : { path }) });
    items = r.method() === 'POST' ? [...items, { ...known[items.length], own: false, linked_at: Date.now() }] : items.filter(item => !path.endsWith(item.id));
    return route.fulfill({ json: { linked: items.length > 0 } });
  });
  await page.goto('/app.html#account');
  const list = page.locator('#sign-ins li');
  const add = page.getByRole('button', { name: 'Add a Google or GitHub sign-in' });
  await add.click();
  await expect(list).toHaveText([/^Google, me@gmail\.com, added /]);
  // The sign-in was only what the device sent, and is over: the next one is chosen afresh.
  expect(sent).toEqual([{ method: 'POST', by: 'DBA', body: { session_token: 'fresh' } }]);
  expect(await page.evaluate(() => localStorage.getItem('stub-session'))).toBe('out');
  await add.click();
  await expect(list).toHaveText([/^Google, me@gmail\.com, added /, /^GitHub, me-hub, added /]);
  await expectHelp(page);
  // Once is enough: coming back later adds nothing.
  await page.reload();
  await expect(list).toHaveCount(2);
  await list.first().getByRole('button', { name: 'Unlink' }).click();
  await expect(list.first()).toContainText('Stop Google, me@gmail.com opening this account?');
  await page.getByRole('button', { name: 'Yes, unlink' }).click();
  await expect(list).toHaveText([/^GitHub, me-hub/]);
  expect(sent.slice(1)).toEqual([{ method: 'POST', by: 'DBA', body: { session_token: 'fresh' } }, { method: 'DELETE', by: 'DBA', path: '/api/v1/account/clerk-link/user_g' }]);
});

/** This device's account page, where the sign-in it adds has an account of its own; `answer` is the server's refusal. */
async function addsUsedSignIn(page, request, code, other = {}) {
  await page.setViewportSize({ width: 390, height: 844 });
  const owner = uniqueName('move');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner);
  await page.evaluate(() => localStorage.setItem('stub-session', 'out'));
  await googleSession(page, owner);
  const sent = []; let items = [];
  const other_account = { account: 'user_old', balance_microdollars: 1_250_000, devices: 2, keys: 1, sites: { count: 1, names: ['old.example'] }, ways_in: { sign_ins: 0, dashboard_devices: 1, recovery_codes: 10, recovery_gates: 0, verified_email: false }, ...other };
  await page.route('**/api/v1/account/clerk-link**', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items } });
    sent.push(route.request().postDataJSON());
    if (!sent.at(-1).leave) return route.fulfill({ status: 409, json: { error: 'It has an account of its own', code, other_account } });
    items = [{ id: 'user_old', own: false, linked_at: Date.now(), accounts: [{ provider: 'google', name: 'old@gmail.com' }] }];
    return route.fulfill({ json: { linked: true, left: 'user_old' } });
  });
  await page.goto('/app.html#account');
  const add = page.getByRole('button', { name: 'Add a Google or GitHub sign-in' });
  await add.click();
  await expect(page.locator('#other-account')).toContainText('user_old');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expectHelp(page);
  return { sent, add, session: () => page.evaluate(() => localStorage.getItem('stub-session')) };
}

test('a sign-in with an account of its own is moved only once the person has seen what stays there', async ({ page, request }) => {
  const { sent, add, session } = await addsUsedSignIn(page, request, 'clerk_user_has_account');
  await expect(page.locator('#other-account')).toContainText('$1.25');
  await expect(page.locator('#other-account')).toContainText('2 devices, 1 API key and 1 site (old.example)');
  await expect(page.locator('#other-account')).toContainText('Without this sign-in it opens with: 1 device signed in to its dashboard, 10 recovery codes.');
  await page.getByRole('button', { name: 'Leave it there' }).click();
  await expect(page.locator('#other-account')).toHaveCount(0);
  await expect.poll(session).toBe('out');
  expect(sent).toEqual([{ session_token: 'fresh' }]);
  await add.click();
  await page.getByRole('button', { name: 'Move the sign-in here' }).click();
  await expect(page.locator('#sign-ins li')).toHaveText([/^Google, old@gmail\.com, added /]);
  expect(sent.slice(1)).toEqual([{ session_token: 'fresh' }, { session_token: 'fresh', leave: true }]);
  expect(await session()).toBe('out');
});

test('a sign-in that is the only way into its own account is not moved, and the page says what to do there', async ({ page, request }) => {
  const { sent } = await addsUsedSignIn(page, request, 'other_account_needs_way_in', { ways_in: { sign_ins: 0, dashboard_devices: 0, recovery_codes: 0, recovery_gates: 0, verified_email: false } });
  await expect(page.locator('#way-in-first')).toContainText('the only way into another account');
  await expect(page.locator('#other-account')).toContainText('Without this sign-in nothing opens it.');
  await expect(page.locator('#move-sign-in')).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

test('an account whose own sign-in was moved says where it went', async ({ page, request }) => {
  const owner = uniqueName('moved');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner);
  await googleSession(page, owner);
  await page.route('**/api/v1/account/clerk-link', route => route.fulfill({ json: { items: [], moved_to: 'acct_NEW' } }));
  await page.goto('/app.html#account');
  await expect(page.locator('#sign-in-moved')).toContainText('now opens acct_NEW');
});

test('a browser signed in with Google is told to become a device before adding another sign-in', async ({ page, request }) => {
  const owner = uniqueName('needs-device');
  await fund(request, owner);
  await page.addInitScript(() => localStorage.setItem('stub-session', 'fresh'));
  await googleSession(page, owner);
  await page.goto('/app.html#account');
  await expect(page.locator('#sign-ins')).toContainText('The account began with it, so it stays.');
  await expect(page.locator('#sign-in-needs-device')).toContainText('make this browser a device first');
  await expect(page.locator('#clerk-link')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Use this browser as a device for the dashboard' })).toBeVisible();
  await expectHelp(page);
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
