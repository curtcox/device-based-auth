import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { separateVisitors, signIn, uniqueName, fund, asLocal } from './helpers.js';

separateVisitors();

const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const query = new URLSearchParams({ client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', response_type: 'code', scope: 'openid profile', state: 'st-123', nonce: 'n-1', code_challenge: challenge, code_challenge_method: 'S256' });

test('the consent page names the site and returns a code or an error', async ({ page }) => {
  const owner = uniqueName('oidc');
  await page.route('https://cronly.org/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at cronly' }));
  await page.goto(`/oauth/authorize?${query}`);
  await expect(page).toHaveURL(/\/authorize(\.html)?\?client_id=cronly\.org/);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#client-name')).toContainText('cronly.org');
  await expect(page.locator('#client-description')).toContainText('cronly');
  await expect(page.locator('#shared-account')).toHaveText(owner);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  expect(new URL(page.url()).searchParams.get('error')).toBe('access_denied');
  expect(new URL(page.url()).searchParams.get('state')).toBe('st-123');

  await page.goto(`/authorize.html?${query}`);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  const back = new URL(page.url());
  expect(back.searchParams.get('code')).toMatch(/^dbac_/);
  expect(back.searchParams.get('state')).toBe('st-123');
});

test('a site that asks for a name and a GitHub login gets only what the person chooses (^sign-in-claims-build)', async ({ page }) => {
  const owner = uniqueName('claims');
  await page.route('https://cronly.org/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at cronly' }));
  await page.request.post('/api/v1/dev/identities', { headers: asLocal(owner), data: { provider: 'github', subject: String(Date.now()), display: { login: 'octocat' } } });
  await signIn(page, owner);
  const asking = new URLSearchParams(query); asking.set('scope', 'openid profile email github');
  const open = () => page.goto(`/authorize.html?${asking}`);
  /** Press Sign in; what the page sent. */
  const allow = async () => {
    const [sent] = await Promise.all([page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/oauth/authorize')), page.getByRole('button', { name: 'Sign in to cronly.org' }).click()]);
    await page.waitForURL(url => url.hostname === 'cronly.org');
    expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
    return sent.postDataJSON().share;
  };
  await open();
  const github = page.getByRole('checkbox', { name: 'GitHub: octocat' });
  await expect(github).not.toBeChecked();
  await expect(page.getByLabel('Name to share')).toHaveValue('');
  await expect(page.locator('#share-claims')).toContainText('verified email address. Your account has none');
  // Nothing chosen: nothing sent, and the sign-in still works.
  expect(await allow()).toBeUndefined();
  await open();
  await github.check();
  await page.getByLabel('Name to share').fill('Ada L.');
  expect(await allow()).toEqual({ github: 'octocat', name: 'Ada L.' });
  // This browser remembers the choice, and it can be taken back.
  await open();
  await expect(github).toBeChecked();
  await expect(page.getByLabel('Name to share')).toHaveValue('Ada L.');
  await github.uncheck();
  expect(await allow()).toEqual({ name: 'Ada L.' });
});

test('a sign-in latency rule times the consent page, and refuses it when too slow (done/signin_latency.md)', async ({ page }) => {
  const owner = uniqueName('oidc-rtt');
  const rule = latency => page.request.put('/api/v1/settings/sign-in-gates', { headers: asLocal(owner), data: { net: { audiences: { 'cronly.org': { client: { latency } } } } } });
  expect((await rule({ max_rtt_ms: 5000, samples: 2 })).ok()).toBeTruthy();
  await page.route('https://cronly.org/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at cronly' }));
  const samples = [];
  page.on('request', r => { if (r.url().endsWith('/api/v1/rtt')) samples.push(r.url()); });
  await signIn(page, owner);
  await page.goto(`/authorize.html?${query}`);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
  expect(samples).toHaveLength(1);
  // Lowering the limit applies at once; a slow answer is refused, and the site hears access_denied.
  expect((await rule({ max_rtt_ms: 1 })).ok()).toBeTruthy();
  await page.route('**/oauth/authorize', async route => { if (route.request().postDataJSON()?.rtt_nonce) await new Promise(r => setTimeout(r, 50)); await route.continue(); });
  await page.goto(`/authorize.html?${query}`);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  expect(new URL(page.url()).searchParams.get('error')).toBe('access_denied');
  expect(new URL(page.url()).searchParams.get('error_description')).toMatch(/only within 1 ms/);
});

test('the consent page refuses an unregistered redirect', async ({ page }) => {
  await signIn(page, uniqueName('oidc-bad'));
  const bad = new URLSearchParams(query); bad.set('redirect_uri', 'https://evil.example/cb');
  await page.goto(`/authorize.html?${bad}`);
  await expect(page.locator('#authorize-root')).toContainText('is not registered for cronly.org');
  await expect(page.getByRole('button', { name: /Sign in to/ })).toHaveCount(0);
});

test('an MCP app registers, the owner sees its permissions and return address, and allows it', async ({ page }) => {
  const owner = uniqueName('mcp');
  const redirect = 'https://agent.example/oauth/callback';
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Helpful <b>Agent</b>', redirect_uris: [redirect] } })).json();
  await page.route('https://agent.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the agent' }));
  const app = new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', scope: 'credentials:read credentials:revoke', state: 'st-9', code_challenge: challenge, code_challenge_method: 'S256', resource: 'http://localhost:8787/mcp' });
  await page.goto(`/oauth/authorize?${app}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  // The name is shown as text, never as markup.
  await expect(page.locator('#client-name')).toHaveText('Helpful <b>Agent</b>');
  await expect(page.locator('#app-scopes li')).toHaveCount(2);
  await expect(page.locator('#app-scopes')).toContainText('Revoke credentials and devices.');
  await expect(page.locator('#return-origin')).toHaveText('https://agent.example');
  await page.getByRole('button', { name: /^Allow / }).click();
  await page.waitForURL(url => url.hostname === 'agent.example');
  const back = new URL(page.url());
  expect(back.searchParams.get('code')).toMatch(/^dbac_/);
  expect(back.searchParams.get('state')).toBe('st-9');
});

test('an app that may change sites changes only those its owner names (^oauth-audience-grants)', async ({ page }) => {
  const owner = uniqueName('sites');
  const site = `${owner}.localhost`; const ns = owner.replace(/[^a-z0-9]/g, '').slice(0, 24);
  await page.request.post('/api/v1/dev/deposit', { headers: asLocal(owner), data: { amount_microdollars: 1_000_000 } });
  const made = await page.request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name: site, namespace: ns, catalog: [{ action: `${ns}:reports:read`, description: 'Read reports' }] } });
  expect(made.ok(), await made.text()).toBe(true);
  const redirect = 'https://agent.example/oauth/callback';
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Site Agent', redirect_uris: [redirect] } })).json();
  await page.route('https://agent.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the agent' }));
  const app = new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', scope: 'audiences:write', code_challenge: challenge, code_challenge_method: 'S256', resource: 'http://localhost:8787/mcp' });
  await page.goto(`/oauth/authorize?${app}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  // Nothing is ticked for the owner, and naming no site is refused with what to do.
  await expect(page.getByRole('checkbox', { name: site })).not.toBeChecked();
  const allow = page.getByRole('button', { name: /^Allow / });
  await allow.click();
  await expect(page.locator('#authorize-root')).toContainText('name at least one it may change');
  await page.getByLabel('Other sites').fill('https://nope');
  await allow.click();
  await expect(page.locator('#authorize-root')).toContainText('is not a site name');
  await page.getByRole('checkbox', { name: site }).check();
  await page.getByLabel('Other sites').fill('Staging.example.com');
  await page.getByLabel('Monthly limit on site changes ($)').fill('0.5');
  await allow.click();
  await page.waitForURL(url => url.hostname === 'agent.example');
  const code = new URL(page.url()).searchParams.get('code');
  expect(code).toMatch(/^dbac_/);
});

test('a local MCP client registered on one loopback port returns on another, after a warning (B17 VX6)', async ({ page }) => {
  const owner = uniqueName('loop');
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Claude Code', redirect_uris: ['http://localhost:7777/callback'] } })).json();
  await page.route('http://127.0.0.1:53111/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back in the CLI' }));
  const app = new URLSearchParams({ client_id: registered.client_id, redirect_uri: 'http://127.0.0.1:53111/callback', response_type: 'code', state: 'st-l', code_challenge: challenge, code_challenge_method: 'S256', resource: 'http://localhost:8787/mcp' });
  await page.goto(`/oauth/authorize?${app}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#authorize-root')).toContainText('only receive the answer on this computer');
  await page.getByRole('button', { name: /^Allow / }).click();
  await page.waitForURL(url => url.port === '53111');
  expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
});

test('an AI client connecting to a site sees that site\'s actions and one connection for all sites (B17 VX6)', async ({ page }) => {
  const owner = uniqueName('conn');
  const redirect = 'https://agent.example/oauth/callback';
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Site Agent', redirect_uris: [redirect] } })).json();
  await page.route('https://agent.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the agent' }));
  const app = new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', scope: 'hashbin:content:write balance:read offline_access', state: 'st-c', code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://hashbin.org/mcp' });
  await page.goto(`/oauth/authorize?${app}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#authorize-root')).toContainText('your hashbin.org account through its MCP server');
  await expect(page.locator('#app-scopes li')).toHaveCount(2);
  await expect(page.locator('#app-scopes')).toContainText('Publish content');
  await expect(page.locator('#connector-note')).toContainText('one Revoke ends it everywhere');
  await page.getByRole('button', { name: /^Allow / }).click();
  await page.waitForURL(url => url.hostname === 'agent.example');
  expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
});

test('a client connecting to a registered audience\'s MCP server is told the site is not run by devicebasedauth.org (^thirdparty-connectors)', async ({ page }) => {
  const owner = uniqueName('tp'); const site = `${uniqueName('portal')}.localhost`; const ns = uniqueName('p').replace(/[^a-z0-9-]/g, '').slice(0, 30);
  await fund(page.request, owner);
  const made = await page.request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name: site, namespace: ns, catalog: [{ action: `${ns}:reports:read`, description: 'Read reports' }], connector: { mcp_url: `https://${site}/mcp`, default_actions: [`${ns}:reports:read`] } } });
  expect(made.ok()).toBeTruthy();
  const redirect = 'https://agent.example/oauth/callback';
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Portal Agent', redirect_uris: [redirect] } })).json();
  const app = new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', state: 'st-p', code_challenge: challenge, code_challenge_method: 'S256', resource: `https://${site}/mcp` });
  await page.goto(`/oauth/authorize?${app}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#authorize-root')).toContainText(`your ${site} account through its MCP server`);
  await expect(page.locator('#third-party-site')).toContainText('not by devicebasedauth.org');
  await expect(page.locator('#app-scopes')).toContainText('Read reports');
});

test('connecting to a site with no account linked there offers to create or link one first (B17 VX6)', async ({ page }) => {
  const owner = uniqueName('link');
  const redirect = 'https://agent.example/oauth/callback';
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Site Agent', redirect_uris: [redirect] } })).json();
  await page.route('https://agent.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the agent' }));
  // What subetha would answer, through DBA (the local stack has no subetha to ask).
  let linked = false;
  const asked = [];
  await page.route('**/api/v1/oauth/site-link?**', route => { asked.push(new URL(route.request().url()).searchParams.get('resource')); return route.fulfill({ json: { site: 'subetha.us', linked, link_url: 'https://subetha.us/console/#tab=devices', signin_url: 'https://subetha.us/console/#signin=dba', cost_microdollars: 0 } }); });
  const app = new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', state: 'st-l', code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://subetha.us/mcp' });
  await page.goto(`/oauth/authorize?${app}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#site-link')).toContainText('You don’t have a subetha.us account linked to devicebasedauth.org yet.');
  await expect(page.locator('#site-signup')).toHaveAttribute('href', 'https://subetha.us/console/#signin=dba');
  await expect(page.locator('#site-link-existing')).toHaveAttribute('href', 'https://subetha.us/console/#tab=devices');
  expect(asked).toEqual(['https://subetha.us/mcp']);
  linked = true;
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.locator('#site-link')).toContainText('Your subetha.us account is linked.');
  // Approval was never blocked.
  await page.getByRole('button', { name: /^Allow / }).click();
  await page.waitForURL(url => url.hostname === 'agent.example');
  expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
});

test('one consent connects the other sites too; the next site returns without a screen (B17 VX6)', async ({ page }) => {
  const owner = uniqueName('conn2');
  await fund(page.request, owner);
  const redirect = 'https://agent.example/oauth/callback';
  const verifier = 'v'.repeat(50);
  const pkce = createHash('sha256').update(verifier).digest('base64url');
  const registered = await (await page.request.post('/oauth/register', { data: { client_name: 'Multi Agent', redirect_uris: [redirect] } })).json();
  await page.route('https://agent.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the agent' }));
  const ask = resource => new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', state: 'st-m', code_challenge: pkce, code_challenge_method: 'S256', resource });
  await page.goto(`/oauth/authorize?${ask('https://hashbin.org/mcp')}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.locator('#connector-others li')).toHaveCount(2);
  // Nothing is ticked for the owner; a limit is asked for only where the client will connect.
  for (const site of [/cronly\.org/, /subetha\.us/]) await expect(page.getByRole('checkbox', { name: site })).not.toBeChecked();
  await expect(page.getByLabel(/Monthly limit at cronly\.org/)).toBeHidden();
  await page.getByRole('checkbox', { name: /cronly\.org/ }).check();
  await page.getByLabel(/Monthly limit at cronly\.org/).fill('2.50');
  await expect(page.locator('#connector-limits')).toContainText('No limit set: only your balance at hashbin.org');
  await page.getByRole('button', { name: /^Allow / }).click();
  await page.waitForURL(url => url.hostname === 'agent.example');
  const code = new URL(page.url()).searchParams.get('code');
  const tokens = await page.request.post('/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: registered.client_id, redirect_uri: redirect, code_verifier: verifier } });
  expect(tokens.status()).toBe(200);
  // cronly was ticked: no screen. subetha was not: the screen asks.
  await page.goto(`/oauth/authorize?${ask('https://cronly.org/mcp')}`);
  await page.waitForURL(url => url.hostname === 'agent.example');
  expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
  await page.goto(`/oauth/authorize?${ask('https://subetha.us/mcp')}`);
  await expect(page.getByRole('button', { name: /^Allow / })).toBeVisible();
  // Asking for more at cronly starts from the limit it has, and a malformed one stops the approval.
  const wider = ask('https://cronly.org/mcp'); wider.set('scope', 'read run');
  await page.goto(`/oauth/authorize?${wider}`);
  const limit = page.locator('#connector-limits').getByLabel(/Monthly limit at cronly\.org/);
  await expect(limit).toHaveValue('2.5');
  await limit.fill('0.001');
  await page.getByRole('button', { name: /^Allow / }).click();
  await expect(page.locator('#authorize-root')).toContainText('must be dollars and cents');
});

test('sign-in is refused from an address outside the account\'s network rule, and allowed inside it (task B10 N8)', async ({ page }) => {
  const owner = uniqueName('signin-net');
  await page.route('https://cronly.org/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at cronly' }));
  const rule = cidrs => page.request.put('/api/v1/settings/sign-in-gates', { headers: { Authorization: `LocalDev ${owner}` }, data: { net: { default: { client: { addresses: { cidrs } } } } } });
  expect((await rule(['203.0.113.0/24'])).ok()).toBe(true);
  await page.goto(`/oauth/authorize?${query}`);
  await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  expect(new URL(page.url()).searchParams.get('error')).toBe('access_denied');
  // Every address (the local server's client address varies by machine); widening the rule
  // applies at once when no sign-in gates are set.
  const widened = await rule(['0.0.0.0/0', '::/0']);
  expect(widened.ok(), await widened.text()).toBe(true);
  await page.goto(`/authorize.html?${query}`);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
});
