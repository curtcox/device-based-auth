import { describe, it, expect, beforeEach, vi } from 'vitest';
import { REFRESH_REUSE_GRACE_MS } from './durable-objects/account/refresh-rotation.js';
import { testEnv, call, worker, meter, funds, setFunds, ORIGIN, requestToken, refusedScope } from '../test-utils/env.js';
import { sha256b64u, createVerifier, createSiteAuth, decodeJws } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';

// task B17 VX6 (todo/vendor_integrations.md §4, todo/anthropic_integration.md §5.2): connector
// records. One record per MCP client, grants per first-party site, one status bit, one Revoke.

const verifier = 'v'.repeat(50);
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const CHATGPT = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_CB = 'https://chatgpt.com/connector_platform_oauth_redirect';
let env; let challenge;
const fetcher = (url, init) => worker.fetch(new Request(url, init), env);
beforeEach(async () => {
  clearCimdCache();
  env = await testEnv(); challenge = await sha256b64u(verifier);
  const docs = new Map([[CLAUDE, { client_id: CLAUDE, redirect_uris: [CLAUDE_CB] }], [CHATGPT, { client_id: CHATGPT, redirect_uris: [CHATGPT_CB] }]]);
  env.CIMD_FETCH = async url => { const doc = docs.get(String(url)); return doc ? new Response(JSON.stringify(doc), { headers: { 'Content-Type': 'application/json' } }) : new Response('nope', { status: 404 }); };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function connect(resource, scope, client_id = CLAUDE, redirect_uri = CLAUDE_CB, before = () => {}, chosen = {}) {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id, redirect_uri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource, approve: true, ...(scope ? { scope } : {}), ...chosen } });
  if (approved.status !== 200 || !approved.body.redirect || approved.body.denied) return approved;
  const code = new URL(approved.body.redirect).searchParams.get('code');
  before();
  return requestToken(env, { grant_type: 'authorization_code', code, client_id, redirect_uri, code_verifier: verifier, resource });
}
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const site = (audience, namespace, scopes) => createSiteAuth({ issuer: ORIGIN, audience, namespace, scopes, linkedUser: async acct => `${namespace}-${acct}`, fetch: fetcher, acceptConnectorTokens: true });
const bearer = (token, url = 'https://hashbin.org/mcp') => new Request(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });

describe('connector records', () => {
  it('Claude connects to hashbin: a one-site, one-hour bearer token the site verifies offline', async () => {
    const before = await balance();
    const tokens = await connect('https://hashbin.org/mcp', 'balance:read content:write offline_access');
    expect(tokens.status).toBe(200);
    expect(await balance()).toBe(before - price('issue'));
    expect(tokens.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'hashbin:balance:read hashbin:content:write' });
    expect(tokens.body.refresh_token).toMatch(/^dbar_/);
    const { header, payload } = decodeJws(tokens.body.access_token);
    expect(header.typ).toBe('at+jwt');
    expect(payload).toMatchObject({ aud: ['hashbin.org'], acct: 'alice', svc: 'connector', client_id: CLAUDE, device: { kind: 'connector', name: 'Claude (connector)' }, grants: [{ actions: ['hashbin:balance:read', 'hashbin:content:write'] }] });
    expect(payload.exp - payload.iat).toBe(3600);
    expect(payload.cnf).toBeUndefined();
    // It is not a sign-in token.
    const userinfo = await worker.fetch(new Request(`${ORIGIN}/oauth/userinfo`, { headers: { Authorization: `Bearer ${tokens.body.access_token}` } }), env);
    expect(userinfo.status).toBe(401);

    const hashbin = site('hashbin.org', 'hashbin', ['balance:read', 'content:write', 'content:delete']);
    const result = await hashbin.authenticate(bearer(tokens.body.access_token));
    expect(result).toMatchObject({ ok: true, kind: 'connector', userId: 'hashbin-alice', scopes: ['balance:read', 'content:write'], session: false });
    expect(hashbin.allows(result, 'content:delete')).toBe(false);
    // A site that has not opted in refuses them; another site's audience check refuses too.
    const plain = createVerifier({ issuer: ORIGIN, audience: 'hashbin.org', fetch: fetcher });
    expect(await plain.authenticateRequest(bearer(tokens.body.access_token))).toMatchObject({ ok: false, code: 'connector_tokens_not_accepted' });
    expect(await site('cronly.org', 'cronly', ['read']).authenticate(bearer(tokens.body.access_token))).toMatchObject({ ok: false, code: 'wrong_audience' });
  });

  it('a second site extends the same record; the default is read-only; sign-in is never granted', async () => {
    const first = await connect('https://hashbin.org/mcp');
    expect(first.body.scope).toBe('hashbin:balance:read hashbin:transactions:read');
    const before = await balance();
    const defaults = (await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLAUDE)}&resource=${encodeURIComponent('https://subetha.us/mcp')}`)).body.connector.default_actions;
    expect(defaults).toEqual(['account:read', 'subscribe']);
    const second = await connect('https://mcp.subetha.us/mcp', 'account:read');
    expect(second.status).toBe(200);
    expect(await balance()).toBe(before - price('issue'));
    const a = decodeJws(first.body.access_token).payload; const b = decodeJws(second.body.access_token).payload;
    expect(b.cid).toBe(a.cid);
    expect(b).toMatchObject({ aud: ['subetha.us'], grants: [{ actions: ['subetha:account:read'] }] });
    const listed = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items.find(c => c.cid === a.cid);
    expect(listed).toMatchObject({ kind: 'service', purpose: 'connector', aud: ['hashbin.org', 'subetha.us'] });
    expect(refusedScope(await connect('https://cronly.org/mcp', 'session'))).toBe('cronly.org has no such permission: session');
    expect((await connect('https://evil.example/mcp')).body.code).toBe('invalid_target');
    // DBA's own MCP server still makes an API-key style connection, not a connector record.
    const own = await connect(`${ORIGIN}/mcp`);
    expect(decodeJws(own.body.access_token).payload.svc).toBeUndefined();
  });

  it('leaves out the sign-in scopes ChatGPT adds from our metadata, and still refuses an unknown one', async () => {
    const chatgpt = (resource, scope) => connect(resource, scope, CHATGPT, CHATGPT_CB);
    const asked = await chatgpt('https://hashbin.org/mcp', 'openid profile email device balance:read offline_access');
    expect(asked.status).toBe(200);
    expect(asked.body.scope).toBe('hashbin:balance:read');
    // Only sign-in scopes: the read-only default, as when it asks for nothing.
    expect((await chatgpt('https://cronly.org/mcp', 'openid profile')).body.scope).toBe((await connect('https://cronly.org/mcp')).body.scope);
    expect((await chatgpt(`${ORIGIN}/mcp`, 'openid profile account:read')).body.scope).toBe('account:read');
    expect(refusedScope(await chatgpt('https://hashbin.org/mcp', 'profile everything:write "quoted\u00e9'))).toBe('hashbin.org has no such permission: everything:write ?quoted?');
  });

  it('refresh rotates; an old refresh token revokes the whole record, which sites see in the status list', async () => {
    const tokens = await connect('https://hashbin.org/mcp', 'balance:read');
    await connect('https://cronly.org/mcp', 'read');
    const before = await balance();
    const refreshed = await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CLAUDE, resource: 'https://hashbin.org/mcp' });
    expect(refreshed.status).toBe(200);
    expect(await balance()).toBe(before - price('token'));
    expect(refreshed.body.refresh_token).not.toBe(tokens.body.refresh_token);
    expect(decodeJws(refreshed.body.access_token).payload.aud).toEqual(['hashbin.org']);
    // The wrong client, or another site's resource, is refused without harming the record.
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: CHATGPT })).body.error).toBe('invalid_grant');
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: CLAUDE, resource: 'https://cronly.org/mcp' })).body.error).toBe('invalid_grant');
    // A retry of the first refresh inside the grace window gets the same successor, free.
    const retried = await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CLAUDE, resource: 'https://hashbin.org/mcp' });
    expect(retried.status).toBe(200);
    expect(retried.body.refresh_token).toBe(refreshed.body.refresh_token);
    expect(await balance()).toBe(before - price('token'));
    // Once the successor has rotated, reuse of the first refresh token stops everything.
    const third = await requestToken(env, { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: CLAUDE });
    expect(third.status).toBe(200);
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CLAUDE })).body.error).toBe('invalid_grant');
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: third.body.refresh_token, client_id: CLAUDE })).body.error).toBe('invalid_grant');
    expect(await site('hashbin.org', 'hashbin', ['balance:read']).authenticate(bearer(third.body.access_token))).toMatchObject({ ok: false, code: 'revoked' });
    // Connecting again makes a new record.
    const again = await connect('https://hashbin.org/mcp');
    expect(decodeJws(again.body.access_token).payload.cid).not.toBe(decodeJws(tokens.body.access_token).payload.cid);
  });

  it('racing refreshes converge on one successor; reuse after the grace window revokes', async () => {
    const tokens = await connect('https://subetha.us/mcp', 'subetha:publish subetha:subscribe');
    expect(tokens.status).toBe(200);
    const before = await balance();
    const params = { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CLAUDE, resource: 'https://subetha.us/mcp' };
    const [a, b] = await Promise.all([requestToken(env, params), requestToken(env, params)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.refresh_token).toBe(b.body.refresh_token);
    expect(await balance()).toBe(before - price('token'));
    // The converged successor keeps working.
    const next = await requestToken(env, { ...params, refresh_token: a.body.refresh_token });
    expect(next.status).toBe(200);
    // A fresh chain: its first token presented again after the window is a leaked copy.
    const later = await requestToken(env, { ...params, refresh_token: next.body.refresh_token });
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REFRESH_REUSE_GRACE_MS + 1000);
    try {
      expect((await requestToken(env, { ...params, refresh_token: next.body.refresh_token })).body.error).toBe('invalid_grant');
      expect((await requestToken(env, { ...params, refresh_token: later.body.refresh_token })).body.error).toBe('invalid_grant');
    } finally { spy.mockRestore(); }
    const [cred] = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items.filter(c => c.purpose === 'connector');
    expect(cred?.revoked_reason ?? cred?.revoked_at).toBeTruthy();
  });

  it('subetha.us: an empty balance refreshes into a short token marked unpaid; a top-up makes the next one ordinary', async () => {
    const tokens = await connect('https://subetha.us/mcp', 'subetha:publish subetha:subscribe');
    const kept = await funds(env, 'alice'); await setFunds(env, 'alice', 0);
    const params = { grant_type: 'refresh_token', client_id: CLAUDE, resource: 'https://subetha.us/mcp' };
    const empty = await requestToken(env, { ...params, refresh_token: tokens.body.refresh_token });
    expect(empty).toMatchObject({ status: 200, body: { token_type: 'Bearer', expires_in: 120 } });
    const payload = decodeJws(empty.body.access_token).payload;
    expect(payload.unpaid).toBe(true);
    expect(payload.exp - payload.iat).toBe(120);
    // The site's verifier accepts it as the same connection and hands on the mark.
    const subetha = site('subetha.us', 'subetha', ['publish', 'subscribe']);
    expect(await subetha.authenticate(bearer(empty.body.access_token, 'https://subetha.us/mcp'))).toMatchObject({ ok: true, payload: { unpaid: true } });
    // Retrying the spent token is no way round it, even with money: the same unpaid rotation.
    await setFunds(env, 'alice', kept);
    const replay = await requestToken(env, { ...params, refresh_token: tokens.body.refresh_token });
    expect(decodeJws(replay.body.access_token).payload.unpaid).toBe(true);
    expect(replay.body.refresh_token).toBe(empty.body.refresh_token);
    const before = await balance();
    const paid = await requestToken(env, { ...params, refresh_token: empty.body.refresh_token });
    expect(paid).toMatchObject({ status: 200, body: { expires_in: 3600 } });
    expect(decodeJws(paid.body.access_token).payload).not.toHaveProperty('unpaid');
    expect(await balance()).toBe(before - price('token'));
  });

  it('other sites and the gateway still refuse a refresh on an empty balance, keeping the refresh token', async () => {
    const tokens = await connect('https://hashbin.org/mcp');
    const kept = await funds(env, 'alice'); await setFunds(env, 'alice', 0);
    const params = { grant_type: 'refresh_token', client_id: CLAUDE, refresh_token: tokens.body.refresh_token };
    expect(await requestToken(env, params)).toMatchObject({ status: 503, body: { error: 'temporarily_unavailable' } });
    await setFunds(env, 'alice', kept);
    expect((await requestToken(env, params)).status).toBe(200);
  });

  it('one Revoke in the dashboard ends every site; ChatGPT keeps a stable refresh token', async () => {
    const tokens = await connect('https://cronly.org/mcp', 'read run', CHATGPT, CHATGPT_CB);
    expect(tokens.status).toBe(200);
    const again = await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CHATGPT });
    expect(again.body.refresh_token).toBe(tokens.body.refresh_token);
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CHATGPT })).status).toBe(200);
    const { cid } = decodeJws(tokens.body.access_token).payload;
    expect((await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' })).status).toBe(200);
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CHATGPT })).body.error).toBe('invalid_grant');
    expect(await site('cronly.org', 'cronly', ['read', 'run']).authenticate(bearer(again.body.access_token, 'https://cronly.org/mcp'))).toMatchObject({ ok: false, code: 'revoked' });
  });

  it('a monthly limit set at consent goes into that site\'s grant and stays until it is changed (§9.3)', async () => {
    const ask = (resource, extra) => call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CLAUDE, redirect_uri: CLAUDE_CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', resource, approve: true, ...extra } });
    const redeem = async answer => decodeJws((await requestToken(env, { grant_type: 'authorization_code', code: new URL(answer.body.redirect).searchParams.get('code'), client_id: CLAUDE, redirect_uri: CLAUDE_CB, code_verifier: verifier })).body.access_token).payload;
    const hashbin = 'https://hashbin.org/mcp'; const cronly = 'https://cronly.org/mcp';

    const first = await redeem(await ask(hashbin, { also: ['cronly.org'], budgets: { 'hashbin.org': 5, 'cronly.org': 2.5 } }));
    expect(first.grants).toMatchObject([{ limits: { spend_usd_per_month: 5 } }]);
    // The other site's limit is in its own grant, also when no screen is shown for it.
    expect((await redeem(await ask(cronly, { only_if_granted: true }))).grants[0].limits).toEqual({ spend_usd_per_month: 2.5 });
    // The next screen starts from them; an answer that says nothing about a site keeps its limit.
    expect((await ask(hashbin, { only_if_granted: true, scope: 'content:write' })).body).toEqual({ consent_required: true, budgets: { 'hashbin.org': 5, 'cronly.org': 2.5 }, cost_microdollars: 0 });
    expect((await redeem(await ask(hashbin, { scope: 'content:write' }))).grants[0].limits).toEqual({ spend_usd_per_month: 5 });
    // Only an explicit null removes one.
    expect((await redeem(await ask(hashbin, { budgets: { 'hashbin.org': null } }))).grants[0].limits).toBeUndefined();
    for (const budgets of [{ 'subetha.us': 1 }, { 'hashbin.org': -1 }, { 'hashbin.org': '5' }, [5]]) expect((await ask(hashbin, { budgets })).body.code).toBe('invalid_request');
  });

  it('registering apps is granted only on websites the owner names (^gateway-register-app)', async () => {
    const hashbin = 'https://hashbin.org/mcp'; const scope = 'apps:read apps:register';
    const grants = async (asked, chosen) => { const tokens = await connect(hashbin, asked, CLAUDE, CLAUDE_CB, undefined, chosen); return { scope: tokens.body.scope, grants: decodeJws(tokens.body.access_token).payload.grants }; };
    const silent = asked => connect(hashbin, asked, CLAUDE, CLAUDE_CB, undefined, { only_if_granted: true });
    // Naming none leaves it out; with nothing else asked for, there is nothing to connect.
    expect(await grants(scope)).toEqual({ scope: 'hashbin:apps:read', grants: [{ actions: ['hashbin:apps:read'] }] });
    expect((await connect(hashbin, 'apps:register')).body.code).toBe('app_websites_required');
    expect((await connect(hashbin, scope, CLAUDE, CLAUDE_CB, undefined, { app_websites: ['https://you.example/'] })).body.code).toBe('invalid_app_websites');
    expect((await silent(scope)).body.consent_required).toBe(true);

    const register = { actions: ['hashbin:apps:register'], resources: ['https://you.example', 'shared:https://you.example'] };
    const named = await grants(scope, { app_websites: ['https://you.example'], app_websites_shared: true, budgets: { 'hashbin.org': 5 } });
    expect(named).toEqual({ scope: 'hashbin:apps:read hashbin:apps:register', grants: [{ actions: ['hashbin:apps:read'], limits: { spend_usd_per_month: 5 } }, register] });
    // Asked again, it is covered with the websites it has; a wider request starts from them.
    expect(decodeJws((await silent('apps:register')).body.access_token).payload.grants).toEqual(named.grants);
    expect((await silent(`${scope} content:write`)).body).toMatchObject({ consent_required: true, budgets: { 'hashbin.org': 5 }, app_websites: ['https://you.example'], app_websites_shared: true });
    // The next consent replaces the websites, or takes the permission away.
    expect((await grants(scope, { app_websites: ['https://other.example'] })).grants[1].resources).toEqual(['https://other.example']);
    expect((await grants(scope)).grants).toEqual([{ actions: ['hashbin:apps:read'], limits: { spend_usd_per_month: 5 } }]);
  });

  it('one consent connects several sites; the next site needs no second screen', async () => {
    const described = (await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLAUDE)}&resource=${encodeURIComponent('https://hashbin.org/mcp')}`)).body.connector;
    expect(described.others.map(o => o.site)).toEqual(['cronly.org', 'subetha.us']);
    expect(Object.keys(described.others[0].default_actions)).toContain('read');
    const ask = (resource, extra) => call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CLAUDE, redirect_uri: CLAUDE_CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', resource, approve: true, ...extra } });
    // Nothing granted yet: the page has to ask.
    expect((await ask('https://cronly.org/mcp', { only_if_granted: true })).body).toMatchObject({ consent_required: true });
    expect((await ask('https://hashbin.org/mcp', { also: ['nope.example'] })).body.code).toBe('invalid_request');

    const approved = await ask('https://hashbin.org/mcp', { scope: 'balance:read content:write', also: ['cronly.org', 'subetha.us', 'hashbin.org'] });
    const code = new URL(approved.body.redirect).searchParams.get('code');
    const first = await requestToken(env, { grant_type: 'authorization_code', code, client_id: CLAUDE, redirect_uri: CLAUDE_CB, code_verifier: verifier });
    expect(first.body.scope).toBe('hashbin:balance:read hashbin:content:write');
    const { cid } = decodeJws(first.body.access_token).payload;
    const listed = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items.find(c => c.cid === cid);
    expect(listed.aud).toEqual(['hashbin.org', 'cronly.org', 'subetha.us']);

    // Claude then authorizes cronly on its own: an earlier consent covers it, so no screen, and
    // a narrower request does not take away what was allowed.
    const silent = await ask('https://cronly.org/mcp', { only_if_granted: true });
    expect(silent.body.redirect).toMatch(/code=/);
    const cronly = await requestToken(env, { grant_type: 'authorization_code', code: new URL(silent.body.redirect).searchParams.get('code'), client_id: CLAUDE, redirect_uri: CLAUDE_CB, code_verifier: verifier });
    expect(decodeJws(cronly.body.access_token).payload).toMatchObject({ cid, aud: ['cronly.org'] });
    expect((await ask('https://hashbin.org/mcp', { only_if_granted: true, scope: 'balance:read' })).body.redirect).toMatch(/code=/);
    // Wider than before: back to the screen.
    expect((await ask('https://cronly.org/mcp', { only_if_granted: true, scope: 'read run' })).body).toMatchObject({ consent_required: true });
    // Another client gets nothing from Claude's consent.
    const other = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CHATGPT, redirect_uri: CHATGPT_CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://cronly.org/mcp', approve: true, only_if_granted: true } });
    expect(other.body).toMatchObject({ consent_required: true });
  });

  it('the consent page learns the site and its actions', async () => {
    const described = await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLAUDE)}&resource=${encodeURIComponent('https://hashbin.org/mcp')}`);
    expect(described.body).toMatchObject({ resource: 'https://hashbin.org/mcp', connector: { site: 'hashbin.org', default_actions: ['balance:read', 'transactions:read'] } });
    expect(described.body.connector.actions['content:write']).toMatch(/Publish/);
    expect(described.body.connector.actions.session).toBeUndefined();
  });

  it('costs: each consent is an issuance, a refresh is a token', async () => {
    const m = meter(env);
    const within = (op, got) => {
      expect(got.doRequests, `${op} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS[op].doRequests);
      expect(got.rowWrites, `${op} rows written`).toBeLessThanOrEqual(OPERATIONS[op].rowWrites);
    };
    const first = await connect('https://hashbin.org/mcp', undefined, CLAUDE, CLAUDE_CB, () => m.reset());
    within('issue', m.read());
    await connect('https://cronly.org/mcp', undefined, CLAUDE, CLAUDE_CB, () => m.reset());
    within('issue', m.read());
    m.reset();
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: CLAUDE })).status).toBe(200);
    within('token', m.read());
  });

  it('online /api/v1/authorize accepts connector tokens (including CA-bound) and checks grants and revocation', async () => {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'operator', body: { amount_microdollars: 1_000_000 } });
    const key = await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'subetha-online', scopes: ['authorize'] } });
    const tokens = await connect('https://subetha.us/mcp', 'subetha:routing:write subetha:tokens:write');
    expect(tokens.status).toBe(200);
    const bodyHash = await sha256b64u('{"kind":"webhook"}');
    const ask = (credential, action) => call(env, 'POST', '/api/v1/authorize', {
      auth: `ApiKey ${key.body.secret}`,
      body: { credential, audience: 'subetha.us', action, request: { method: 'POST', url: 'https://subetha.us/mcp', body_sha256: bodyHash } }
    });
    expect((await ask(tokens.body.access_token, 'subetha:routing:write')).body).toMatchObject({ allow: true, code: 'ok', account: 'alice' });
    expect((await ask(tokens.body.access_token, 'subetha:publish')).body).toMatchObject({ allow: false, code: 'forbidden' });
    // Catalog-gated action without a gate on the connector grant still fails closed with gate_required.
    expect((await ask(tokens.body.access_token, 'subetha:tokens:write')).body).toMatchObject({ allow: false, reasons: ['gate_required'] });
    // CA-bound connector token (cnf.ca, no cnf.jkt) is also accepted without a DPoP proof.
    env.PROVIDER_FLAGS = '{"chatgpt_mtls":true}';
    env.CHATGPT_MTLS_CA = 'CN=ChatGPT Connector CA';
    const chatgptTokens = await connect('https://subetha.us/mcp', 'subetha:routing:write', CHATGPT, CHATGPT_CB);
    expect(decodeJws(chatgptTokens.body.access_token).payload.cnf).toEqual({ ca: 'CN=ChatGPT Connector CA' });
    expect((await ask(chatgptTokens.body.access_token, 'subetha:routing:write')).body).toMatchObject({ allow: true, code: 'ok', account: 'alice' });
    // Revoking the connector record immediately denies online checks.
    const { cid } = decodeJws(tokens.body.access_token).payload;
    await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' });
    expect((await ask(tokens.body.access_token, 'subetha:routing:write')).body).toMatchObject({ allow: false, code: 'revoked' });
  });
});
