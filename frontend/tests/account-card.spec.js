// Which account a decision is for, shown where it is made, with a way to another one (^md-show-account).
import { test, expect } from '@playwright/test';
import { asLocal, becomeDashboardDevice, fund, separateVisitors, signIn, startEnrollment, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';
import { googleSession } from './google.js';

test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });
separateVisitors();

const SITE = new URLSearchParams({ client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', response_type: 'code', scope: 'openid', state: 'keep-me', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' });
const card = page => page.locator('#account-card');
const useLocal = async (page, name) => { await page.getByLabel('Local account name').fill(name); await page.getByRole('button', { name: 'Use local account' }).click(); };
const other = page => page.getByText('Use another account', { exact: true }).click();
/** The account's age as an old one's: every account here was opened by its test. */
const aged = page => page.route('**/api/v1/account', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), created_at: Date.parse('2026-01-01') } }); });

/** Each kind of sign-in: how to get it, and what the card says of it. */
const KINDS = {
  'a local account': [signIn, owner => `Local account "${owner}".`],
  'a device of the account': [becomeDashboardDevice, () => 'is one of its devices.'],
  'Google or GitHub': [async (page, owner) => { await page.addInitScript(() => { localStorage.setItem('stub-session', 'fresh'); }); await googleSession(page, owner); }, () => 'Signed in with Google or GitHub as owner@example.com.']
};
for (const [kind, [enter, says]] of Object.entries(KINDS)) test(`both pages show the account and how it is signed in: ${kind}`, async ({ page, request }) => {
  const owner = uniqueName('card');
  await fund(request, owner);
  await enter(page, owner);
  const start = await startEnrollment(request, { name: 'Build box' });
  for (const [address, acts] of [[`/approve.html#${start.request}`, 'It will own this credential and pay for it.'], [`/authorize.html?${SITE}`, 'cronly.org will know you as this account.']]) {
    await page.goto(address);
    await expect(page.locator('#acting-account')).toHaveText(owner);
    await expect(card(page)).toContainText(says(owner));
    await expect(card(page)).toContainText(acts);
    await expect(page.locator('#stray-account')).toContainText('This account was opened');
    await other(page);
    // Signing out would revoke a device, so there it is another window instead.
    await expect(page.getByRole('button', { name: 'Switch account' })).toHaveCount(kind === 'a device of the account' ? 0 : 1);
    await expectHelp(page, { intro: address.startsWith('/approve') });
  }
  if (kind === 'a device of the account') await expect(card(page)).toContainText('Open cronly.org in a private window');
});

test('an empty account says so, and one with a past and a balance has no warning', async ({ page, request }) => {
  const [empty, used] = [uniqueName('empty'), uniqueName('used')];
  await fund(request, used);
  const start = await startEnrollment(request);
  await aged(page);
  await signIn(page, empty);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#stray-account')).toHaveText('This account has no balance. If you already use another one, this may not be the one you want.');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await other(page);
  await page.getByLabel('Device name').fill('Renamed box');
  await page.getByRole('button', { name: 'Switch account' }).click();
  await useLocal(page, used);
  // The same request, with what was typed.
  await expect(page.locator('#acting-account')).toHaveText(used);
  await expect(page.getByLabel('Device name')).toHaveValue('Renamed box');
  await expect(page.locator('#stray-account')).toHaveCount(0);
  await page.getByRole('button', { name: /^Approve for/ }).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
  const { items } = await (await request.get('/api/v1/credentials', { headers: asLocal(used) })).json();
  expect(items).toHaveLength(1);
});

test('switching on the sign-in page keeps the site’s request', async ({ page, request }) => {
  const [first, second] = [uniqueName('first'), uniqueName('second')];
  await fund(request, first); await fund(request, second);
  await page.route('https://cronly.org/**', route => route.fulfill({ contentType: 'text/plain', body: 'back at cronly' }));
  await signIn(page, first);
  await page.goto(`/authorize.html?${SITE}`);
  await other(page);
  await page.getByRole('button', { name: 'Switch account' }).click();
  await useLocal(page, second);
  await expect(page.locator('#acting-account')).toHaveText(second);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  const answer = new URL(page.url()).searchParams;
  expect(answer.get('state')).toBe('keep-me'); expect(answer.get('code')).toMatch(/^dbac_/);
});

test('a page for one account offers no other', async ({ page, request }) => {
  const owner = uniqueName('only');
  await fund(request, owner); await signIn(page, owner);
  const start = await startEnrollment(request, { account: owner });
  await page.goto(`/approve.html#${start.request}`);
  await expect(card(page)).toContainText('Only this account can be used here.');
  await expect(page.locator('#other-ways')).toHaveCount(0);
});
