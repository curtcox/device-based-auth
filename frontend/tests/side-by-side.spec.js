// Several devices of one account, side by side (^md-side-by-side): told apart by name, and signing
// out, revoking or losing one leaves the others. Also runs in WebKit at phone size (^md-webkit).
import { test, expect } from '@playwright/test';
import { anotherBrowser, asLocal, enrollViaApi, fund, readCode, separateVisitors, signIn, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';
import { createProof } from '../../packages/verify/src/index.js';

separateVisitors();
// Each device is paired in for real, which takes about 6 seconds: the two screens ask every 2.
test.beforeEach(() => { test.slow(); });

/** An account whose owner is signed in on `page`, and `add`, which puts another browser on it. */
async function account({ page, browser, request }, prefix) {
  const owner = uniqueName(prefix);
  await fund(request, owner);
  await signIn(page, owner);
  const add = async name => {
    const device = await anotherBrowser(browser);
    await device.page.goto('/pair.html');
    await readCode(page, device.page);
    const field = page.getByLabel('Name on your account');
    await expectHelp(page);
    if (name) await field.fill(name);
    const called = await field.inputValue();
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(device.page.locator('#pair-joined')).toBeVisible();
    return { ...device, name: called };
  };
  return { owner, add };
}
const rowOf = (page, name) => page.locator('#view tbody tr').filter({ has: page.locator('strong').getByText(name, { exact: true }) });
async function devicesOn(page) {
  await page.goto('about:blank'); // so that the next line loads the page again, wherever this one was
  await page.goto('/app.html#devices');
  await expect(page.getByRole('heading', { name: 'Devices', level: 1 })).toBeVisible();
}
async function revoke(page, name) {
  await devicesOn(page);
  await rowOf(page, name).getByRole('button', { name: 'Revoke device' }).click();
  await page.getByRole('button', { name: 'Yes, revoke all' }).click();
  await expect(page.locator('#flash')).toContainText('Revoked the device and 1 credential.');
  await expect(rowOf(page, name)).toContainText('revoked');
}
/** The page in front of a device that was just revoked says so, and leads to the sign-in panel. */
async function toldOnPage(page) {
  await page.getByRole('button', { name: 'Sign in again' }).first().click();
  await expect(page.getByLabel('Local account name')).toBeVisible();
}
/** Still in: its list marks it, and only it, as this browser. */
async function stillIn({ page, name }) {
  await devicesOn(page);
  await expect(rowOf(page, name)).toContainText('this browser');
  await expect(page.locator('#view tbody').getByText('this browser')).toHaveCount(1);
}

test('each has its own name; signing out, revoking or losing one leaves the others, and one is replaced', async ({ page, browser, request }) => {
  const { add } = await account({ page, browser, request }, 'beside');
  const [phone, twin, tablet] = [await add(), await add(), await add('Ann’s tablet')];
  // Two of one kind get different names without anyone typing one.
  expect(phone.name).toMatch(/^\S+ \((Chrome|Safari)\)$/);
  expect(twin.name).toBe(`${phone.name} 2`);
  await devicesOn(page);
  expect((await page.locator('#view tbody tr strong').allTextContents()).sort()).toEqual([phone.name, twin.name, tablet.name].sort());
  for (const device of [phone, twin, tablet]) await stillIn(device);

  await phone.page.getByRole('button', { name: 'Sign out (revokes this browser)' }).click();
  await expect(phone.page.getByLabel('Local account name')).toBeVisible();
  for (const device of [twin, tablet]) await stillIn(device);

  await revoke(tablet.page, twin.name);
  await twin.page.reload();
  await expect(twin.page.locator('main')).toContainText('Credential has been revoked');
  await toldOnPage(twin.page);
  await stillIn(tablet);

  // Lost: gone with everything in it. Its owner revokes it and adds another in its place.
  await tablet.context.close();
  await revoke(page, tablet.name);
  const replacement = await add();
  // The name is free again, as the device that had it is revoked.
  expect(replacement.name).toBe(phone.name);
  for (const { context } of [phone, twin, replacement]) await context.close();
});

const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const SITE = { client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback' };
const ASKING = new URLSearchParams({ ...SITE, response_type: 'code', scope: 'openid', state: 'st', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' });
/** Open the consent page and return its button; press it and return what the site redeems. */
async function consent({ page, context }) {
  await context.route('https://cronly.org/**', route => route.fulfill({ contentType: 'text/plain', body: 'back at cronly' }));
  await page.goto(`/oauth/authorize?${ASKING}`);
  const button = page.getByRole('button', { name: 'Sign in to cronly.org' });
  await expect(button).toBeVisible();
  return button;
}
async function codeFrom(device) {
  await (await consent(device)).click();
  await device.page.waitForURL(url => url.hostname === 'cronly.org');
  return new URL(device.page.url()).searchParams.get('code');
}
const redeem = async (request, code) => (await request.post('/oauth/token', { form: { grant_type: 'authorization_code', code, code_verifier: VERIFIER, ...SITE } })).json();

test('a revoked device can finish no sign-in to a site, and the others can', async ({ page, browser, request }) => {
  const { add } = await account({ page, browser, request }, 'beside-site');
  await fund(request, 'operator'); // cronly.org's owner pays for its sign-ins
  const [phone, open, laptop] = [await add('Phone'), await add('Tablet'), await add('Laptop')];
  const code = await codeFrom(phone);
  // Revoked with the consent page in front of it.
  const button = await consent(open);
  await revoke(page, phone.name); await revoke(page, open.name);
  expect((await redeem(request, code)).error).toBe('invalid_grant');
  await button.click();
  await expect(open.page.locator('#authorize-root')).toContainText('Credential has been revoked');
  await expectHelp(open.page);
  await toldOnPage(open.page);
  await expect(open.page).toHaveURL(/authorize.*client_id=cronly\.org/);
  expect((await redeem(request, await codeFrom(laptop))).id_token).toBeTruthy();
  for (const { context } of [phone, open, laptop]) await context.close();
});

/** A robot of `owner`'s that needs an approval, and how it asks. */
async function robot(request, owner) {
  await fund(request, 'operator'); // hashbin.org's owner, who asks for the decision
  const key = await (await request.post('/api/v1/keys', { headers: asLocal('operator'), data: { name: uniqueName('verifier'), scopes: ['authorize'] } })).json();
  const issued = await enrollViaApi(request, owner, { name: 'Release bot', grants: [{ actions: ['hashbin:content:delete'], require: { step_up: true } }] });
  return async () => {
    const url = 'https://hashbin.org/api/content/abc';
    const proof = await createProof({ ...issued.device, method: 'DELETE', url, credential: issued.credential });
    return (await request.post('/api/v1/authorize', { headers: { Authorization: `ApiKey ${key.secret}` }, data: { credential: issued.credential, proof, request: { method: 'DELETE', url }, audience: 'hashbin.org', action: 'hashbin:content:delete', resource: 'abc' } })).json();
  };
}
const approvals = page => page.goto('/app.html#approvals');
const approveIt = page => page.locator('#approval-list').getByRole('button', { name: 'Approve', exact: true });

test('a revoked device can approve nothing, and another one can', async ({ page, browser, request }) => {
  const { owner, add } = await account({ page, browser, request }, 'beside-approve');
  const ask = await robot(request, owner);
  const [phone, laptop] = [await add('Phone'), await add('Laptop')];
  expect((await ask()).code).toBe('step_up_required');
  for (const device of [phone, laptop]) { await approvals(device.page); await expect(approveIt(device.page)).toBeVisible(); }
  await revoke(page, phone.name);
  await approveIt(phone.page).click();
  await toldOnPage(phone.page);
  expect((await ask()).allow).not.toBe(true);
  await approveIt(laptop.page).click();
  await expect(laptop.page.locator('#flash')).toContainText('Approved for the next use');
  expect((await ask()).allow).toBe(true);
  for (const { context } of [phone, laptop]) await context.close();
});

test('a device in another account sees and can approve nothing of this one', async ({ page, browser, request }) => {
  const { owner, add } = await account({ page, browser, request }, 'beside-mine');
  const ask = await robot(request, owner);
  const mine = await add('Phone');
  await ask();
  const own = path => request.get(path, { headers: asLocal(owner) }).then(response => response.json());
  const [waiting] = (await own('/api/v1/gate-requests')).items;
  const listed = (await own('/api/v1/devices')).items;
  const theirs = await anotherBrowser(browser);
  const stranger = await account({ page: theirs.page, browser, request }, 'beside-theirs');
  const other = await stranger.add('Stray phone');
  await approvals(other.page);
  await expect(other.page.locator('#approval-list')).toContainText('Nothing is waiting for your approval.');
  await devicesOn(other.page);
  await expect(other.page.locator('#view tbody tr strong')).toHaveText(['Stray phone']);
  // Knowing the ids does not help: the page's own signed requests are refused.
  const tries = [
    ['POST', `/api/v1/gate-requests/${waiting.id}/answer`, { entry: 0, gate: 'owner', decision: 'allow' }],
    ...listed.flatMap(({ id, credentials: [{ cid }] }) => [['GET', `/api/v1/devices/${id}`], ['POST', `/api/v1/devices/${id}/revoke`, {}], ['GET', `/api/v1/credentials/${cid}`], ['DELETE', `/api/v1/credentials/${cid}`]])
  ];
  expect(listed).toHaveLength(2);
  const answers = await other.page.evaluate(async requests => {
    const { api } = await import('/js/api.js');
    return Promise.all(requests.map(([method, path, body]) => api(path, { method, ...(body ? { body } : {}) }).then(() => 'taken', error => error.status)));
  }, tries);
  expect(answers).toEqual(tries.map(() => 404));
  expect((await ask()).allow).not.toBe(true);
  await stillIn(mine);
  for (const { context } of [mine, theirs, other]) await context.close();
});
