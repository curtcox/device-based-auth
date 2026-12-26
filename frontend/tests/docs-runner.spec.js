// The interactive docs' runner (todo/interactive_docs.md §5, task B18 DX4), served locally by
// scripts/serve-runner.mjs on 127.0.0.1:8789: a different site from the docs on localhost, as
// dba-run.dev is on production. The docs page's CSP allows exactly that frame origin.
import { test, expect } from './test.js';
import { serveRunner } from '../../scripts/serve-runner.mjs';
import { fund, signIn, uniqueName, asLocal, ORIGIN } from './helpers.js';

const RUNNER = 'http://127.0.0.1:8789';
const page_ = slug => `/docs/examples/${slug}.html?runner=${encodeURIComponent(RUNNER)}`;
let runner;

// One runner server for the file, so its tests stay in one worker.
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => { runner = await serveRunner({ port: 8789, dba: ORIGIN, docs: [ORIGIN] }); });
test.afterAll(async () => { await runner?.close(); });
// No separateVisitors(): its CF-Connecting-IP header would go on the runner's cross-origin API
// calls too, and a custom header there needs a CORS preflight the API does not allow.

const runnerFrame = page => page.frameLocator('iframe.docs-runner-frame');
const status = page => page.locator('.docs-toolbar-status');

/** Replace one cell's code through its editor, as a reader would. */
async function edit(page, label, source) {
  const area = page.getByLabel(label, { exact: true });
  await area.fill(source);
}

test('Preview replays the recorded run and spends nothing', async ({ page }) => {
  await page.goto(page_('whoami'));
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  const frame = runnerFrame(page);
  await expect(frame.locator('.totals')).toContainText('Spent this run: 0 µ$');
  await expect(frame.locator('body')).toContainText('Device dev_EXAMPLE0001 of account acct_EXAMPLE0001');
});

test('the code frame has no network, storage or access to its parent', async ({ page }) => {
  await page.goto(page_('whoami'));
  await edit(page, 'Step 2: describe', `export async function run(ctx) {
  const tryIt = async fn => { try { const value = await fn(); return value === undefined ? 'undefined' : 'reachable'; } catch { return 'blocked'; } };
  const seen = {
    fetch: typeof fetch, xhr: typeof XMLHttpRequest, websocket: typeof WebSocket, beacon: typeof navigator.sendBeacon,
    localStorage: await tryIt(() => localStorage.length), indexedDB: await tryIt(() => indexedDB.open('x')),
    cookie: await tryIt(() => { document.cookie = 'a=b'; return document.cookie || undefined; }),
    parent: await tryIt(() => parent.document.title), top: await tryIt(() => top.location.href),
    script: await tryIt(() => import('${ORIGIN}/docs-kit/escape.js'))
  };
  ctx.log('probe ' + JSON.stringify(seen));
}`);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  const line = await runnerFrame(page).locator('pre.log', { hasText: 'probe ' }).textContent();
  expect(JSON.parse(line.slice('probe '.length))).toEqual({
    fetch: 'undefined', xhr: 'undefined', websocket: 'undefined', beacon: 'undefined',
    localStorage: 'blocked', indexedDB: 'blocked', cookie: 'blocked', parent: 'blocked', top: 'blocked', script: 'blocked'
  });
});

test('a shared link shows its changes, loads them only on a click, and runs nothing', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(page_('whoami'));
  await edit(page, 'Step 2: describe', 'export async function run(ctx) { ctx.log(\'shared edit\'); }\n');
  await page.getByRole('button', { name: 'Share' }).click();
  const link = await status(page).getByRole('link', { name: 'share link' }).getAttribute('href');
  expect(link).toMatch(/#edits=[A-Za-z0-9_-]+$/);
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto(`${link.replace('#', `?runner=${encodeURIComponent(RUNNER)}#`)}`);
  await expect(page.locator('.docs-banner')).toContainText('Someone else changed this code');
  await expect(page.locator('.docs-banner .docs-diff')).toContainText('shared edit');
  await expect(page.getByLabel('Step 2: describe', { exact: true })).not.toHaveValue(/shared edit/);
  await page.getByRole('button', { name: 'Load these changes into the editor' }).click();
  await expect(page.getByLabel('Step 2: describe', { exact: true })).toHaveValue(/shared edit/);
  await expect(page.locator('.docs-banner')).toContainText('Nothing has run');
  await expect(page.locator('iframe.docs-runner-frame')).toHaveCount(0);
});

/** Wait until the runner frame stops growing: a click while it resizes can land beside its target. */
async function settled(page) {
  let last = -1;
  await expect.poll(async () => { const now = await page.locator('iframe.docs-runner-frame').evaluate(f => f.getBoundingClientRect().height); const same = now === last; last = now; return same; }, { intervals: [150] }).toBe(true);
}

/** Click Run, approve the runner in the popup as the signed-in owner. */
async function runAndApprove(page) {
  await page.getByRole('button', { name: 'Run on production' }).click();
  const frame = runnerFrame(page);
  const approve = frame.getByRole('button', { name: 'Approve on devicebasedauth.org' });
  await approve.waitFor();
  await settled(page);
  const popup = page.waitForEvent('popup');
  // By keyboard: a coordinate click into the cross-site frame misses when it is partly out of view.
  await approve.press('Enter');
  const approval = await popup;
  await approval.getByRole('button', { name: /^Approve for/ }).click();
  await expect(approval.getByText('Approved')).toBeVisible();
  return frame;
}

test('a live run: approve, refuse a fifth host, wait on a billable call, send nothing when refused, end the session', async ({ page, request }) => {
  const owner = uniqueName('docs-runner'); await fund(request, owner);
  await signIn(page, owner);
  const sent = [];
  page.on('request', r => { const url = new URL(r.url()); if (r.method() !== 'OPTIONS' && (url.pathname === '/api/v1/token' || url.hostname === 'example.com')) sent.push(r.url()); });
  await page.goto(page_('quote-and-token'));
  // Edited code asks for a host outside the four sites: refused by the trusted frame, never sent.
  await edit(page, 'Step 2: token', "export async function run(ctx) { await ctx.fetch('https://example.com/'); }\n");
  const frame = await runAndApprove(page);
  await expect(status(page)).toHaveText(/^Stopped: Refused: https:\/\/example\.com is not one of the sites/, { timeout: 30000 });
  expect(sent).toEqual([]);

  // The published code: the billable call is priced and waits; refusing it sends nothing more.
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('button', { name: 'Run on production' }).click();
  await expect(frame.locator('.confirm')).toContainText('Confirm a billable call');
  await expect(frame.locator('.confirm')).toContainText('dba:op/post_api_v1_token');
  // Only the price quote has gone out (with its preflight and DPoP nonce retry, if any).
  const real = () => sent.filter(url => !url.includes('dry_run=1'));
  expect(sent.length).toBeGreaterThan(0);
  expect(real()).toEqual([]);
  await settled(page);
  await frame.getByRole('button', { name: 'Do not send' }).click();
  await expect(status(page)).toHaveText(/^Stopped: Not sent/, { timeout: 30000 });
  expect(real()).toEqual([]);

  // Again, confirmed: sent once, charged the quoted price.
  await page.getByRole('button', { name: 'Run on production' }).click();
  await frame.getByRole('button', { name: 'Confirm', exact: true }).waitFor();
  await settled(page);
  await frame.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  await expect(frame.locator('pre.log', { hasText: 'token for' })).toContainText('200:');
  expect(new Set(real()).size).toBe(1);

  await settled(page);
  await frame.getByRole('button', { name: 'End session' }).click();
  await expect(frame.locator('body')).toContainText('Session ended');
  const list = await (await request.get('/api/v1/credentials', { headers: asLocal(owner) })).json();
  const mine = list.items.filter(item => item.device?.name === 'devicebasedauth.org docs runner');
  expect(mine.length).toBeGreaterThan(0);
  expect(mine.every(item => item.state === 'revoked')).toBe(true);
});

test('approving more actions revokes the narrower credential, and End session leaves none active', async ({ page, request }) => {
  const owner = uniqueName('docs-widen'); await fund(request, owner);
  await signIn(page, owner);
  const active = async () => {
    const list = await (await request.get('/api/v1/credentials', { headers: asLocal(owner) })).json();
    return list.items.filter(item => item.device?.name === 'devicebasedauth.org docs runner' && item.state === 'active').map(item => item.grants.flatMap(grant => grant.actions).sort());
  };
  await page.goto(page_('whoami'));
  await runAndApprove(page);
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  await page.goto(page_('balance'));
  const frame = await runAndApprove(page);
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  expect(await active()).toEqual([['dba:account:read', 'dba:credentials:read']]);
  await settled(page);
  await frame.getByRole('button', { name: 'End session' }).press('Enter');
  await expect(frame.locator('body')).toContainText('Session ended');
  expect(await active()).toEqual([]);
});

test('a handoff: the dashboard opens with the form filled in, sends nothing itself, and the run reads the result back', async ({ page, request }) => {
  const owner = uniqueName('docs-gate'); await fund(request, owner);
  await signIn(page, owner);
  await page.goto(page_('webhook-gate'));
  const frame = await runAndApprove(page);
  const open = frame.getByRole('link', { name: 'Open the dashboard' });
  await open.waitFor({ timeout: 30000 });
  await settled(page);
  const popup = page.waitForEvent('popup');
  await open.press('Enter');
  const dashboard = await popup;
  const form = dashboard.locator('#gate-webhook-form');
  await expect(form.locator('[data-prefilled]')).toContainText('Filled in by a devicebasedauth.org docs example');
  await expect(form.getByLabel('URL')).toHaveValue('https://approvals.example.com/dba');
  await expect(form.getByLabel('Public key (JWK) for late answers')).toHaveValue(/"kty": "EC"/);
  expect(new URL(dashboard.url()).hash).toBe('#gates');
  // Nothing was sent until the owner submits.
  const webhooks = async () => (await (await request.get('/api/v1/gates', { headers: asLocal(owner) })).json()).items.filter(gate => gate.kind === 'webhook');
  expect(await webhooks()).toEqual([]);
  await form.getByRole('button', { name: 'Add approval service' }).click();
  await expect(dashboard.locator('#flash')).toContainText('Added gate');
  expect((await webhooks()).map(gate => gate.label)).toEqual(['Docs example approval service']);
  await dashboard.close();

  await settled(page);
  await frame.getByRole('button', { name: 'I have done it, continue' }).press('Enter');
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  await expect(frame.locator('body')).toContainText('Docs example approval service');
});

test('a step may renew the runner\'s credential, which the runner keeps, but never rotate it', async ({ page, request }) => {
  const owner = uniqueName('docs-renew'); await fund(request, owner);
  await signIn(page, owner);
  await page.goto(page_('renewal'));
  const frame = await runAndApprove(page);
  const confirmRenewal = async () => {
    const confirm = frame.getByRole('button', { name: 'Confirm', exact: true });
    await confirm.waitFor({ timeout: 30000 });
    await settled(page);
    await confirm.press('Enter');
  };
  await confirmRenewal();
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  await expect(frame.locator('pre.log', { hasText: 'rotated: false' })).toContainText('.1 → ');
  // Again: only possible because the runner now holds version 2 (version 1 is refused as superseded).
  await page.getByRole('button', { name: 'Run on production' }).press('Enter');
  await confirmRenewal();
  await expect(status(page)).toHaveText('Finished.', { timeout: 30000 });
  await expect(frame.locator('pre.log', { hasText: '.2 → ' })).toContainText('.3');

  await edit(page, 'Step 1: renew', `export async function run(ctx) {
  await ctx.fetch(\`\${ctx.sites.dba}/api/v1/credentials/\${ctx.dba.payload.cid}/renew\`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ new_key_proof: 'x.y.z' }) });
}`);
  await page.getByRole('button', { name: 'Run on production' }).press('Enter');
  await expect(status(page)).toHaveText(/^Stopped: Refused: the runner keeps its own key/, { timeout: 30000 });
  const list = await (await request.get('/api/v1/credentials', { headers: asLocal(owner) })).json();
  expect(list.items.filter(item => item.device?.name === 'devicebasedauth.org docs runner').map(item => item.jti.split('.').at(-1))).toEqual(['3']);
});

test('the dashboard fills only listed forms from a prefill link', async ({ page, request }) => {
  const owner = uniqueName('docs-prefill'); await fund(request, owner);
  await signIn(page, owner);
  const link = (form, fields) => `/app.html#gates&prefill=${encodeURIComponent(JSON.stringify({ form, fields }))}`;
  // Sign-in gates can lock the owner out: no link may fill them.
  await page.goto(link('sign-in-gates-form', { settings: '{"default":[]}' }));
  await expect(page.locator('#sign-in-gates-form')).toBeVisible();
  await expect(page.locator('#sign-in-gates-form textarea[name="settings"]')).not.toHaveValue('{"default":[]}');
  await expect(page.locator('[data-prefilled]')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('#gates');
  // A listed form fills, and is only filled: the TOTP secret appears only after the owner submits.
  await page.goto('about:blank');
  await page.goto(link('gate-totp-form', { label: 'Docs example authenticator' }));
  await expect(page.locator('#gate-totp-form').getByLabel('Label')).toHaveValue('Docs example authenticator');
  await expect(page.locator('#gate-totp-form [data-prefilled]')).toContainText('nothing has been sent');
  await expect(page.locator('#totp-secret')).toHaveCount(0);
});

test('a 402 stops the run and the reader may send a problem report', async ({ page, request }) => {
  const owner = uniqueName('docs-broke');
  const issue = (await (await request.get('/api/v1/quote?op=issue')).json()).quote_microdollars;
  await fund(request, owner, issue); // enough to approve the runner, nothing left to read with
  await signIn(page, owner);
  await page.goto(page_('whoami'));
  const frame = await runAndApprove(page);
  await expect(status(page)).toHaveText(/^Stopped:/, { timeout: 30000 });
  await expect(frame.locator('.call')).toContainText('402');
  await settled(page);
  await frame.getByRole('button', { name: 'Report a problem' }).click();
  await settled(page);
  await expect(frame.locator('#report-card pre')).toContainText('"example": "dba:example/whoami"');
  await expect(frame.locator('#report-card pre')).toContainText('"step": 0');
  await expect(frame.locator('#report-card pre')).toContainText('"error_code": "insufficient_balance"');
  await frame.getByLabel('Note (optional)').fill('ran out of credit');
  await settled(page);
  // By keyboard: a coordinate click into this cross-site frame, partly scrolled out of view,
  // does not reach it in Chromium under Playwright.
  await frame.locator('#report-card').getByRole('button', { name: 'Send' }).press('Enter');
  await expect(frame.locator('#report-card')).toContainText('the report was sent');
});
