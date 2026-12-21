// Help on the consent pages people land on from other apps (frontend/js/help.js): approving a
// device's enrollment (with an app manifest too), allowing a site or app on the OAuth consent
// page, and answering a gate request. Each page is checked in the states a person sees it in.
import { test, expect } from '@playwright/test';
import { separateVisitors, fund, uniqueName, startEnrollment, enrollViaApi, asLocal } from './helpers.js';
import { expectHelp } from './help-check.js';
import { generateKeyPair, exportPublicJwk, signJws, createProof } from '../../packages/verify/src/index.js';
import { hotp } from '../../src/services/totp.js';

separateVisitors();

const unbase32 = text => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let value = 0; const out = []; for (const c of text) { value = (value << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(out); };
const code = (secret, offset = 0) => hotp(secret, Math.floor(Date.now() / 30000) + offset);
const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const signInQuery = new URLSearchParams({ client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', response_type: 'code', scope: 'openid profile', state: 'st', nonce: 'n', code_challenge: challenge, code_challenge_method: 'S256' });

/** An enrollment whose answer goes back to the page that opens it (so the popup offers to close). */
async function enrollmentFor(request, origin, grants) {
  const pair = await generateKeyPair(false);
  const jwk = await exportPublicJwk(pair.publicKey);
  const signed = await signJws({ typ: 'dba-enroll+jwt', jwk }, { iat: Math.floor(Date.now() / 1000), aud: ['hashbin.org'], grants, device: { name: 'Kitchen tablet', kind: 'browser' }, return_origin: origin }, pair.privateKey);
  const response = await request.post('/api/v1/enrollments', { data: { request: signed } });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

/**
 * Sign in as a local account without the dashboard (these pages are what is checked here): the
 * name is kept in this browser's storage, as the sign-in panel keeps it.
 */
async function signIn(page, name) {
  await page.goto('/gate.html');
  await page.evaluate(async name => (await import('/js/auth.js')).setLocalUser(name), name);
}

/** An authenticator app gate, set up and activated through the API. */
async function totpGate(request, owner, label) {
  const made = await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'totp', label } })).json();
  const secret = unbase32(made.setup.secret);
  expect((await request.post(`/api/v1/gates/${made.id}/activate`, { headers: asLocal(owner), data: { code: await code(secret) } })).ok()).toBeTruthy();
  return { id: made.id, secret };
}

test('the approval page explains the request, every field and both decisions', async ({ page, request, baseURL }) => {
  const owner = uniqueName('help-approve');
  await fund(request, owner);
  await totpGate(request, owner, 'Phone app');
  const grants = [{ actions: ['hashbin:content:write'], where: { source: 'device', areas: [{ lat: 38.627123, lon: -90.199456, radius_m: 150 }] } }];
  const start = await enrollmentFor(request, new URL(baseURL).origin, grants);

  // Signed out: the request and the sign-in it needs, which says what the page is for.
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.getByRole('heading', { name: /Kitchen tablet/ })).toBeVisible();
  await expect(page.locator('#approve-intro')).toBeHidden();
  await expectHelp(page);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#approve-form')).toBeVisible();
  await expect(page.locator('#approve-intro')).toBeVisible();
  await expectHelp(page);

  // In a popup the way the SDK opens it (signed in already: the name is in this browser).
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate(url => { window.open(url); }, `/approve.html#${start.request}`)]);
  await expect(popup.locator('#approve-form')).toBeVisible();
  await expect(popup.locator('#coarsen-areas')).toBeVisible();
  await expect(popup.locator('#confirm-gate')).toContainText('Phone app');
  await expect(popup.getByLabel('Device name')).toHaveAccessibleDescription(/every site the device visits can read it/);
  await expect(popup.getByRole('button', { name: 'Deny' })).toHaveAccessibleDescription(/nothing is charged/);
  await expectHelp(popup);

  // After narrowing the grants and asking for confirmation.
  await popup.getByRole('button', { name: /Use coarse areas/ }).click();
  await expect(popup.locator('#edited-descriptions')).toContainText('within 1 km');
  await popup.getByLabel('Require confirmation').check();
  await popup.getByLabel('Every (hours)').fill('12');
  await expectHelp(popup);

  // Decided: the popup can close.
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await expect(popup.getByRole('button', { name: 'Close window' })).toBeVisible();
  await expectHelp(popup);
});

test('an app manifest\'s budgets and checks are explained on the approval page', async ({ page, request }) => {
  const owner = uniqueName('help-app'); await fund(request, owner);
  expect((await request.post('/api/v1/joined', { headers: asLocal(owner), data: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } })).ok()).toBeTruthy();
  const manifest = { dba_app: 1, name: 'Doorbell log', origins: ['https://doorbell.example'], purpose: 'Keep rings.', grants: [
    { aud: 'hashbin.org', actions: ['hashbin:content:write'], budget_usd_per_month: 1 },
    { aud: 'cronly.org', actions: ['cronly:run'], resources: ['job:doorbell--*'], budget_usd_per_month: 1 }], budget_usd_per_month: 2 };
  const started = await startEnrollment(request, { manifest, name: 'Doorbell device' });
  await signIn(page, owner);
  await page.goto(`/approve.html#${started.request}`);
  await expect(page.locator('#app-approval')).toContainText('Doorbell log');
  await expect(page.getByLabel('When the combined budget is reached')).toHaveAccessibleDescription(/for good/);
  await expectHelp(page);
  await page.getByRole('button', { name: /^Show linked balances/ }).click();
  await expect(page.locator('#app-balances')).toContainText('requested site budget');
  await expectHelp(page);
});

test('signing in to a site: the consent page explains what is shared, and the gate it may wait for', async ({ page, request }) => {
  const owner = uniqueName('help-oidc'); await fund(request, owner);
  await page.route('https://cronly.org/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at cronly' }));
  // Signed out.
  await page.goto(`/authorize.html?${signInQuery}`);
  await expect(page.getByLabel('Local account name')).toBeVisible();
  await expectHelp(page);
  // Signed in: the consent.
  await signIn(page, owner);
  await page.goto(`/authorize.html?${signInQuery}`);
  await expect(page.locator('#shared-account')).toHaveText(owner);
  await expect(page.getByRole('button', { name: 'Cancel' })).toHaveAccessibleDescription(/without signing in/);
  await expectHelp(page);

  // A site that asks for an email address and a GitHub login too, before and after one is linked.
  const asking = new URLSearchParams([...signInQuery, ['scope', 'openid profile email github']].reverse());
  await page.goto(`/authorize.html?${asking}`);
  await expect(page.locator('#share-claims')).toContainText('Your account has none');
  await expectHelp(page);
  await request.post('/api/v1/dev/identities', { headers: asLocal(owner), data: { provider: 'github', subject: String(Date.now()), display: { login: 'octocat' } } });
  await page.goto(`/authorize.html?${asking}`);
  await expect(page.getByRole('checkbox', { name: 'GitHub: octocat' })).toHaveAccessibleDescription(/this GitHub account is yours/);
  await expectHelp(page);

  // A sign-in gate that can be answered right here.
  const phone = await totpGate(request, owner, 'Phone app');
  expect((await request.put('/api/v1/settings/sign-in-gates', { headers: asLocal(owner), data: { audiences: { 'cronly.org': [{ any: [phone.id], timeout_s: 120 }] } } })).status()).toBe(200);
  await page.goto(`/authorize.html?${signInQuery}`);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await expect(page.locator('#sign-in-gate')).toContainText('Waiting for approval');
  await expect(page.getByRole('button', { name: 'Approve with code' })).toBeVisible();
  await expectHelp(page);

  // The approval link for the same sign-in: the number to type, the code, Approve and Deny.
  const link = (await (await request.post('/oauth/authorize', { headers: asLocal(owner), data: { ...Object.fromEntries(signInQuery), approve: true } })).json()).gate_request.approve_url;
  const approver = await page.context().newPage();
  await approver.goto(new URL(link).pathname + new URL(link).hash);
  await expect(approver.locator('#gate-summary')).toContainText('sign in to cronly.org');
  await expect(approver.getByLabel('Number shown on the sign-in page')).toHaveAccessibleDescription(/If you are not signing in right now, deny/);
  await expectHelp(approver);
  await approver.getByLabel('Code from Phone app').fill(await code(phone.secret, 1));
  await approver.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(approver.locator('#gate-root')).toContainText('Denied.');
  await expectHelp(approver);
});

test('connecting an app: the MCP consent explains permissions, limits and the other sites', async ({ page, baseURL }) => {
  const owner = uniqueName('help-mcp'); await fund(page.request, owner);
  const redirect = 'https://agent.example/oauth/callback';
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Helpful Agent', redirect_uris: [redirect] } })).json();
  const ask = (resource, scope) => new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', state: 'st', code_challenge: challenge, code_challenge_method: 'S256', resource, ...(scope ? { scope } : {}) });
  await signIn(page, owner);

  // The account itself, through devicebasedauth.org's MCP server.
  await page.goto(`/authorize.html?${ask(`${new URL(baseURL).origin}/mcp`, 'credentials:read credentials:revoke')}`);
  await expect(page.locator('#app-scopes li')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Allow / })).toHaveAccessibleDescription(/revoke it at any time/);
  await expectHelp(page);

  // The same, for an app that may change sites: the owner names them.
  await page.goto(`/authorize.html?${ask(`${new URL(baseURL).origin}/mcp`, 'account:read audiences:write')}`);
  await expect(page.getByLabel('Sites', { exact: true })).toBeVisible();
  await expectHelp(page);

  // A site's connector, with the other sites offered read-only.
  await page.goto(`/authorize.html?${ask('https://hashbin.org/mcp')}`);
  await expect(page.locator('#connector-others li')).toHaveCount(2);
  await expectHelp(page);
  await page.getByRole('checkbox', { name: /cronly\.org/ }).check();
  await expect(page.getByLabel(/Monthly limit at cronly\.org/)).toBeVisible();
  await expectHelp(page);

  // A site the account has no account linked at yet.
  await page.route('**/api/v1/oauth/site-link?**', route => route.fulfill({ json: { site: 'subetha.us', linked: false, link_url: 'https://subetha.us/console/#tab=devices', signin_url: 'https://subetha.us/console/#signin=dba', cost_microdollars: 0 } }));
  await page.goto(`/authorize.html?${ask('https://subetha.us/mcp')}`);
  await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible();
  await expectHelp(page);
});

/** A device of `owner` whose delete needs `gate`; hashbin.org's online check opens the request. Returns its approval link's path. */
async function gatedRequest(request, owner, gate) {
  await fund(request, 'operator');
  const key = await (await request.post('/api/v1/keys', { headers: asLocal('operator'), data: { name: 'hashbin verifier', scopes: ['authorize'] } })).json();
  const issued = await enrollViaApi(request, owner, { name: 'Release bot', grants: [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }] });
  const url = 'https://hashbin.org/api/content/abc';
  const proof = await createProof({ ...issued.device, method: 'DELETE', url, credential: issued.credential });
  const pending = await (await request.post('/api/v1/authorize', { headers: { Authorization: `ApiKey ${key.secret}` }, data: { credential: issued.credential, proof, request: { method: 'DELETE', url }, audience: 'hashbin.org', action: 'hashbin:content:delete', resource: 'abc' } })).json();
  expect(pending.code).toBe('gate_pending');
  const link = new URL(pending.gate_request.approve_url);
  return link.pathname + link.hash;
}

test('a gate request for a device\'s action, answered with an authenticator code', async ({ page, request }) => {
  const owner = uniqueName('help-gate'); await fund(request, owner);
  const phone = await totpGate(request, owner, 'Phone app');
  await page.goto(await gatedRequest(request, owner, phone.id));
  await expect(page.locator('#gate-summary')).toContainText('hashbin:content:delete');
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveAccessibleDescription(/Approve only if you started it/);
  await expectHelp(page);
  await page.getByLabel('Code from Phone app').fill(await code(phone.secret, 1));
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#gate-root')).toContainText('Approved. Thank you.');
  await expectHelp(page);
});

test('a gate request answered with a security key', async ({ page, request, baseURL }) => {
  // The local server binds security keys to http://localhost:8787 (APP_ORIGIN in wrangler.local.toml).
  test.skip(new URL(baseURL).origin !== 'http://localhost:8787', 'security keys register only on the local server\'s own origin');
  const owner = uniqueName('help-key'); await fund(request, owner);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'usb', hasResidentKey: false, hasUserVerification: true, isUserVerified: true } });
  // Registered with the module the dashboard's Gates page uses (that page has its own test).
  await page.goto('/gate.html');
  const gate = await page.evaluate(async owner => {
    const { registerPasskey } = await import('/js/register-passkey.js');
    const call = async (path, { method, body }) => {
      const response = await fetch(path, { method, headers: { Authorization: `LocalDev ${owner}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error);
      return json;
    };
    return (await registerPasskey(call, { label: 'YubiKey 5', user_verification: 'preferred' })).id;
  }, owner);
  await page.goto(await gatedRequest(request, owner, gate));
  await expect(page.locator('#gate-summary')).toContainText('Release bot');
  await expect(page.getByRole('button', { name: 'Deny with security key' })).toHaveAccessibleDescription(/Refuses the request at once/);
  await expectHelp(page);
  await page.getByRole('button', { name: 'Approve with security key' }).click();
  await expect(page.locator('#gate-root')).toContainText('Approved. Thank you.');
  await expectHelp(page);
});
