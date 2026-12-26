// A browser in the wrong account moves to the account of another device (^pair-switch): it is told
// what it leaves, is not moved out of an account only it can open, and its Google or GitHub sign-in
// is offered to the new account. Also runs in WebKit at phone size.
import { test, expect } from './test.js';
import { anotherBrowser, asLocal, becomeDashboardDevice, fund, passkeysIn, readCode, registerPasskey, separateVisitors, signIn, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';
import { googleSession } from './google.js';

separateVisitors();
test.beforeEach(() => { test.slow(); });

/** The account someone wants, signed in on `page`, and a phone with nothing in it. */
async function wanted({ page, browser, request }) {
  const owner = uniqueName('wanted');
  await fund(request, owner);
  await signIn(page, owner);
  const { page: phone, context } = await anotherBrowser(browser);
  return { owner, phone, done: async () => { await phone.unrouteAll({ behavior: 'ignoreErrors' }); await context.close(); } };
}
/** The computer lets the phone, which shows a code, into its account. */
async function letIn(page, phone) {
  await readCode(page, phone);
  await page.getByRole('button', { name: /^Approve/ }).click();
  await expect(page.locator('#pair-added')).toBeVisible();
}
async function inAccount(phone, account) {
  await phone.goto('/app.html#account');
  await expect(phone.locator('#account-id')).toHaveText(account);
}
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test('a device leaves the wrong account from its Devices page, told what stays there', async ({ page, browser, request }) => {
  const { owner, phone, done } = await wanted({ page, browser, request });
  const stray = uniqueName('stray');
  await fund(request, stray, 1_250_000);
  await becomeDashboardDevice(phone, stray);
  await phone.goto('/app.html#devices');
  await phone.getByRole('link', { name: 'Move it to the account of another device' }).click();
  await expect(phone.locator('#pair-moves')).toContainText(`${stray} keeps its balance of $1.2`);
  await expect(phone.locator('#pair-moves')).toContainText('still opens with: 1 Google or GitHub sign-in.');
  await expectHelp(phone);
  expect(await fits(phone)).toBe(true);
  await letIn(page, phone);
  await expect(phone.locator('#pair-left')).toContainText(`It has left ${stray}, which keeps its balance and data.`);
  await inAccount(phone, owner);
  const [old] = (await (await request.get('/api/v1/credentials', { headers: asLocal(stray) })).json()).items;
  expect(old.state).toBe('revoked');
  await done();
});

test('the page for adding a device also moves this one', async ({ page, browser, request }) => {
  const { owner, phone, done } = await wanted({ page, browser, request });
  await signIn(phone, uniqueName('stray'));
  await phone.goto('/pair.html');
  await expectHelp(phone);
  await phone.getByRole('button', { name: 'Move this browser instead' }).click();
  await letIn(page, phone);
  await expect(phone.locator('#pair-joined')).toBeVisible();
  // Nothing of the old sign-in is left to fall back to when this device is revoked.
  expect(await phone.evaluate(() => localStorage.getItem('dba-local-user'))).toBeNull();
  await inAccount(phone, owner);
  await done();
});

test('the only way into an account is not moved out of it until there is another', async ({ page, browser, request }) => {
  const { owner, phone, done } = await wanted({ page, browser, request });
  await phone.goto('/signup.html');
  await phone.getByLabel(/I accept the/).check();
  await phone.getByRole('button', { name: 'Continue to payment' }).click();
  await phone.getByRole('button', { name: 'Pay (local development: no card)' }).click();
  await expect(phone.locator('#signup-account')).toHaveText(/^acct_/);
  const paid = await phone.locator('#signup-account').textContent();
  await page.goto('/pair.html');
  const offered = await page.locator('#pair-code').textContent();
  await phone.goto('/pair.html#move');
  await expect(phone.locator('#pair-only-way')).toContainText(`lock you out of ${paid}`);
  await expect(phone.locator('#pair-code')).toHaveCount(0);
  // Being added to another account leaves nothing, so a link from its screen is offered.
  await phone.goto('about:blank'); await phone.goto(`/pair.html#join-${offered}`);
  await expect(phone.locator('#pair-adds')).toContainText(`stays signed in to ${paid} too`);
  await expect(phone.locator('#pair-join')).toBeVisible();
  await expect(page.locator('#pair-code')).toHaveText(offered);
  expect(await fits(phone)).toBe(true);
  await phone.evaluate(async () => { const { api } = await import('/js/api.js'); await api('/api/v1/settings/recovery-codes', { method: 'POST' }); });
  await phone.goto('about:blank'); await phone.goto('/pair.html#move');
  await expect(phone.locator('#pair-moves')).toContainText('still opens with: 10 recovery codes.');
  await letIn(page, phone);
  await expect(phone.locator('#pair-left')).toContainText(`${paid}, which keeps its balance and data. That account opens with: 10 recovery codes.`);
  await inAccount(phone, owner);
  await done();
});

/** A phone whose Google sign-in opened a second account; `answers` are the server's to linking it, in turn. */
async function googlePhone(phone, request, answers, items = []) {
  const stray = uniqueName('stray');
  await fund(request, stray);
  await phone.addInitScript(() => { if (!localStorage.getItem('stub-session')) localStorage.setItem('stub-session', 'fresh'); });
  await googleSession(phone, stray, { provider: 'google', devices: true });
  const sent = [];
  // The local server has no Google or GitHub sign-ins: answer as one that does.
  await phone.route('**/api/v1/account/clerk-link', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items } });
    sent.push(route.request().postDataJSON());
    return route.fulfill(answers.shift());
  });
  await phone.goto('/pair.html#move');
  await expect(phone.locator('#pair-moves')).toContainText(stray);
  return { stray, sent, session: () => phone.evaluate(() => localStorage.getItem('stub-session')) };
}
const bring = phone => phone.getByRole('button', { name: 'Let it open this account' });
const other_account = { account: 'user_stub', balance_microdollars: 1_000_000, devices: 0, keys: 0, sites: { count: 0, names: [] }, ways_in: { sign_ins: 0, dashboard_devices: 0, recovery_codes: 10, recovery_gates: 0, verified_email: false } };
const refusal = code => ({ status: code === 'old_sign_in' ? 403 : 409, json: { error: 'Refused', code, other_account } });

test('its Google sign-in comes along: one touch of the passkey, and only after seeing what stays', async ({ page, browser, request }) => {
  const { owner, phone, done } = await wanted({ page, browser, request });
  await registerPasskey(page, 'Phone passkey');
  await passkeysIn(phone, page);
  const { sent, session } = await googlePhone(phone, request, [refusal('clerk_user_has_account'), { json: { linked: true, left: 'user_stub' } }]);
  await letIn(page, phone);
  await expect(phone.locator('#sign-in-left')).toContainText('Google, owner@example.com, which does not open this account');
  await expectHelp(phone);
  expect(sent).toEqual([]);
  await bring(phone).click();
  await expect(phone.locator('#other-account')).toContainText('It keeps: a balance of $1.00');
  await expectHelp(phone);
  expect(await fits(phone)).toBe(true);
  await phone.getByRole('button', { name: 'Move the sign-in here' }).click();
  await expect(phone.locator('#pair-joined')).toContainText('Google, owner@example.com opens this account too');
  expect(sent).toEqual([{ session_token: 'fresh' }, { session_token: 'fresh', leave: true }]);
  expect(await session()).toBe('out');
  await inAccount(phone, owner);
  await done();
});

for (const [what, { passkey, answers, says, tries }] of Object.entries({
  'an account that cannot confirm it here sends the person to its Account page': { says: ['#sign-in-later', 'Add a Google or GitHub sign-in'], tries: 0 },
  'a sign-in that is too old is chosen again on the Account page': { passkey: true, answers: [refusal('old_sign_in')], says: ['#sign-in-later', 'choose Google, owner@example.com'], tries: 1 },
  'a sign-in that is the only way into its account stays there': { passkey: true, answers: [refusal('other_account_needs_way_in')], says: ['#way-in-first', 'nothing was changed'], tries: 1 }
})) test(what, async ({ page, browser, request }) => {
  const { owner, phone, done } = await wanted({ page, browser, request });
  if (passkey) { await registerPasskey(page, 'Phone passkey'); await passkeysIn(phone, page); }
  const { sent, session } = await googlePhone(phone, request, answers ?? []);
  await letIn(page, phone);
  await bring(phone).click();
  await expect(phone.locator(says[0])).toContainText(says[1]);
  await expectHelp(phone);
  await phone.getByRole('button', { name: 'Go on' }).click();
  await expect(phone.locator('#pair-joined')).toHaveText('This browser is on your account now.');
  expect(sent).toHaveLength(tries);
  expect(await session()).toBe('out');
  await inAccount(phone, owner);
  await done();
});

test('a sign-in that opens the account already is not offered, only ended', async ({ page, browser, request }) => {
  const { owner, phone, done } = await wanted({ page, browser, request });
  const { session } = await googlePhone(phone, request, [], [{ id: 'user_stub', own: false, accounts: [] }]);
  await letIn(page, phone);
  await expect(phone.locator('#pair-joined')).toHaveText('This browser is on your account now.');
  expect(await session()).toBe('out');
  await inAccount(phone, owner);
  await done();
});
