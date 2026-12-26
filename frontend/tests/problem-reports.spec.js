// "Report a problem" (frontend/js/problem-reports.js): signed out, on every ceremony, sending only
// what the person saw and agreed to, and none of the secrets these pages handle.
import { readFile } from 'node:fs/promises';
import { test, expect } from './test.js';
import { fakeReportsRelay } from '../../test-utils/reports-relay.js';
import { fund, separateVisitors, signIn, startEnrollment, uniqueName } from './helpers.js';

separateVisitors();

/** Serves the pages a server with reports turned on, and a relay that opens what it is sent. */
async function withReports(page, { settings } = {}) {
  const relay = await fakeReportsRelay();
  const sent = [];
  await page.route('**/api/public/config', async route => {
    const json = await (await route.fetch()).json();
    await route.fulfill({ json: { ...json, problem_reports: settings === undefined ? relay.settings : settings } });
  });
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' };
  await page.route('https://subetha.us/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    sent.push(route.request());
    return route.fulfill({ status: 201, headers, json: await relay.accept(route.request().postData()) });
  });
  return { relay, sent };
}
const reportButton = page => page.getByRole('button', { name: 'Report a problem' });
const dialogOf = page => page.locator('[data-subetha-report=dialog]');
const offerOf = page => page.locator('[data-subetha-report=offer]');
async function sendReport(page, relay) {
  await dialogOf(page).getByRole('button', { name: 'Send report' }).click();
  await expect(dialogOf(page)).toContainText('The report number is R-');
  return relay.reports.at(-1).text;
}

const PAGES = ['app', 'signup', 'approve', 'pair', 'recover', 'authorize', 'email-link', 'gate'];

test('has no button and makes no offer without a topic', async ({ page }) => {
  const { sent } = await withReports(page, { settings: null });
  for (const name of PAGES) {
    const configured = page.waitForResponse('**/api/public/config');
    await page.goto(`/${name}.html`);
    await configured;
    await page.evaluate(() => setTimeout(() => { throw new TypeError('broken'); }));
    await page.waitForTimeout(150);
    await expect(page.locator('#report-problem'), name).toHaveCount(0);
    await expect(offerOf(page), name).toHaveCount(0);
  }
  expect(sent).toEqual([]);
});

test('has the button, with help, on every page people sign in, sign up, approve, consent, recover and pair on', async ({ page }) => {
  await withReports(page);
  for (const name of PAGES) {
    await page.goto(`/${name}.html`);
    await expect(reportButton(page), name).toBeVisible();
    await expect(reportButton(page), name).toHaveAccessibleDescription(/nothing is sent until you agree/);
  }
});

test('reports a problem signed out, and only what the person saw', async ({ page }) => {
  const { relay, sent } = await withReports(page);
  await page.goto('/app.html');
  await reportButton(page).click();
  const dialog = dialogOf(page);
  await expect(dialog).toContainText('Nothing has been sent yet');
  await expect(dialog).toContainText(/Only the people who run \S+, and the software and AI agents they authorize, can read a report/);
  await expect(dialog).toContainText('deleted after 14 days');
  await dialog.getByLabel('What went wrong? (optional)').fill('The sign-in button does nothing');
  const shown = await dialog.getByLabel('What will be sent', { exact: true }).textContent();
  expect(sent).toEqual([]);
  expect(await sendReport(page, relay)).toBe(shown);
  expect(JSON.parse(shown)).toMatchObject({ app: 'devicebasedauth.org', page: '/app', note: 'The sign-in button does nothing' });
  expect(sent[0].headers().authorization).toBeUndefined();
});

test('offers a report when recovery fails, and closing it sends nothing', async ({ page }) => {
  const { relay, sent } = await withReports(page);
  await page.route('**/api/v1/recover', route => route.fulfill({ status: 503, headers: { 'cf-ray': '9a1b2c3d4e5f6789-ORD' }, json: { error: 'No luck with 7KQ2-M4XW-ZP9D', code: 'unavailable' } }));
  await page.goto('/recover.html');
  const form = page.locator('#recover-code');
  await form.getByLabel('Account id').fill('acct_PLANTED0ACCOUNT');
  await form.getByLabel('Recovery code').fill('7KQ2-M4XW-ZP9D');
  await form.getByRole('button', { name: 'Recover' }).click();
  await offerOf(page).getByRole('button', { name: 'Report it…' }).click();
  await dialogOf(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialogOf(page)).toHaveCount(0);
  expect(sent).toEqual([]);
  await reportButton(page).click();
  // Even typed into the report itself, the code does not leave.
  await dialogOf(page).getByLabel('What went wrong? (optional)').fill('My code 7KQ2-M4XW-ZP9D fails for acct_PLANTED0ACCOUNT');
  const text = await sendReport(page, relay);
  expect(text).not.toMatch(/7KQ2|M4XW|ZP9D|PLANTED/);
  const report = JSON.parse(text);
  expect(report.requests).toContainEqual(expect.objectContaining({ method: 'POST', path: '/api/v1/recover', status: 503, code: 'unavailable', request_id: '9a1b2c3d4e5f6789-ORD' }));
  expect(report.steps).toContainEqual(expect.objectContaining({ what: 'submitted', detail: { form: 'recover-code' } }));
});

test('a refusal is an answer: a wrong recovery code brings no offer', async ({ page }) => {
  await withReports(page);
  await page.goto('/recover.html');
  const form = page.locator('#recover-code');
  await form.getByLabel('Account id').fill('acct_00000000000000000000000000');
  await form.getByLabel('Recovery code').fill('AAAA-BBBB-CCCC');
  await form.getByRole('button', { name: 'Recover' }).click();
  await expect(form.locator('.notice')).toBeVisible();
  await expect(reportButton(page)).toBeVisible();
  await expect(offerOf(page)).toHaveCount(0);
});

test('a refused consent is reported beside its error: saved when SubEtha cannot be reached, then sent under the same number', async ({ page, request }) => {
  const { relay } = await withReports(page);
  const owner = uniqueName('reporter');
  await fund(request, owner);
  const redirect = 'https://planted.example/callback';
  const app = await (await request.post('/oauth/register', { data: { client_name: 'Planted app', redirect_uris: [redirect] } })).json();
  await signIn(page, owner);
  await page.goto(`/authorize.html?${new URLSearchParams({ client_id: app.client_id, redirect_uri: redirect, response_type: 'code', state: 'plantedstate', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', resource: 'https://hashbin.org/mcp', scope: 'offline_access planted:everything' })}`);
  await page.getByRole('button', { name: /^Allow / }).click();
  const refusal = page.locator('#authorize-root .notice.error', { hasText: 'scope may only list' });
  const report = refusal.getByRole('button', { name: 'Report this error' });
  await expect(report).toHaveAccessibleDescription(/nothing is sent until you agree/);
  await expect(page.getByRole('button', { name: 'Report this error' })).toHaveCount(1);
  await expect(offerOf(page)).toHaveCount(0);

  const down = route => route.abort();
  await page.route('https://subetha.us/**', down);
  await report.click();
  await dialogOf(page).getByRole('button', { name: 'Send report' }).click();
  await expect(dialogOf(page)).toContainText("couldn't be sent");
  await expect(dialogOf(page).getByRole('button', { name: 'Copy' })).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent('download'), dialogOf(page).getByRole('button', { name: 'Save as a file' }).click()]);
  const saved = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect(relay.reports).toEqual([]);

  await page.unroute('https://subetha.us/**', down);
  const text = await sendReport(page, relay);
  expect(JSON.parse(text)).toEqual(saved);
  expect(saved.steps).toContainEqual(expect.objectContaining({ what: 'asked for consent', detail: { app: 'not known here', target: 'a built-in site', own_scopes: 'offline_access', other_scopes: 1, own_scopes_not_offered: 'none', other_scopes_not_offered: 1 } }));
  expect(text).not.toMatch(/planted/i);
  for (const secret of [app.client_id, owner, 'hashbin']) expect(text).not.toContain(secret);
  await dialogOf(page).getByRole('button', { name: 'Close' }).click();
  await expect(refusal).toContainText(`The number is ${saved.id}`);
});

test('an enrollment ticket in the address, credentials, codes and passkey data are never in a report', async ({ page, request }) => {
  const { relay } = await withReports(page);
  const owner = uniqueName('reporter');
  await fund(request, owner);
  await signIn(page, owner);
  const { request: ticket, enrollment_id: enrollmentId } = await startEnrollment(request, { name: 'Planted device name' });
  await page.route('**/api/v1/enrollments/approve', route => route.fulfill({ status: 500, json: { error: `Broke on ${ticket}`, code: 'internal' } }));
  await page.goto(`/approve.html#${ticket}`);
  await page.locator('#approve-button').click();
  await expect(offerOf(page).getByRole('button', { name: 'Not now' })).toBeVisible();

  const planted = {
    credential: ticket.replace(/^[^.]+/, 'eyJhbGciOiJFUzI1NiIsInR5cCI6ImRiYSJ9'), token: 'dbae_9fK2mQ7xLpR4sTw8Zp1', code: '7KQ2-M4XW-ZP9D', pairing: 'M4XW-7KQ2',
    assertion: { authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2MFAAAAAQ', signature: 'MEUCIQDx7Yb2Kc9LrVnQ4sTw8Zp1aBcDeFgH' }, attestation: 'o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVjE'
  };
  await page.evaluate(async p => {
    const all = JSON.stringify(p);
    setTimeout(() => { throw new Error(`planted failure ${all}`); });
    setTimeout(() => { throw Object.assign(new TypeError(`Cannot use "${p.credential}"`), { code: p.token }); });
    Promise.reject(all);
    Promise.reject({ name: p.pairing, message: p.code, stack: `at ${p.code} (https://x.example/${p.token}.js:1:1)` });
    const button = document.createElement('button'); button.id = p.token; document.querySelector('main').append(button); button.click(); button.remove();
    await fetch(`/api/v1/credentials/${p.token}?code=${p.code}#${p.credential}`).catch(() => {});
    location.hash = '#planted-fragment/plain-secret-words';
  }, planted);
  await page.waitForTimeout(300);
  await offerOf(page).getByRole('button', { name: 'Report it…' }).click();
  const values = [ticket, enrollmentId, planted.credential, planted.token, planted.code, planted.pairing, planted.assertion.authenticatorData, planted.assertion.signature, planted.attestation, 'plain-secret-words'];
  await dialogOf(page).getByLabel('What went wrong? (optional)').fill(`It broke. ${values.join(' , ')}`);
  const text = await sendReport(page, relay);
  for (const secret of [...values, ...ticket.split('.'), ...planted.credential.split('.')]) expect(text).not.toContain(secret);
  expect(text).not.toContain('Planted device name');
  expect(text).not.toContain(owner);
  const report = JSON.parse(text);
  expect(report.note).toContain('It broke.');
  expect(report.page).toBe('/approve');
  expect(report.requests).toContainEqual(expect.objectContaining({ method: 'POST', path: '/api/v1/enrollments/approve', status: 500, code: 'internal' }));
  expect(report.requests).toContainEqual(expect.objectContaining({ path: '/api/v1/credentials/*' }));
  expect(report.steps).toContainEqual(expect.objectContaining({ what: 'pressed', detail: { button: 'approve-button', form: 'approve-form' } }));
  expect(report.errors.map(error => error.name)).toContain('TypeError');
});

for (const [name, address, secret] of [
  ['an emailed link', '/email-link.html#emv_plainwordsofatoken', 'plainwordsofatoken'],
  ['a pairing code', '/pair.html#join-ABCD-EFGH', 'ABCD-EFGH'],
  ['a gate link', '/gate.html#plainwords.ofasignedlink', 'ofasignedlink'],
  ['a sign-in request', '/authorize.html?client_id=planted.example&redirect_uri=https%3A%2F%2Fplanted.example%2Fcb&response_type=code&scope=openid&state=plantedstate&nonce=plantednonce&code_challenge=plantedchallenge&code_challenge_method=S256', 'planted']
]) {
  test(`${name} in the address is not in the report`, async ({ page }) => {
    const { relay } = await withReports(page);
    await page.goto(address);
    await reportButton(page).click();
    await dialogOf(page).getByLabel('What went wrong? (optional)').fill(`I opened ${address}`);
    const text = await sendReport(page, relay);
    expect(text).not.toContain(secret);
    expect(JSON.parse(text).page).toBe(address.replace(/\.html.*/, ''));
  });
}
