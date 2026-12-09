import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { sha256b64u, decodeJws, verifyJws } from '../packages/verify/src/index.js';
import { CLIENT_PRESETS, clientPreset, presetAllows } from './auth/client-presets.js';

// STATUS B17 VX6 (MS §10.1): confidential clients registered by hand on the dashboard for
// products that ask an admin for a client id and secret. The client is the same signed client
// /oauth/register gives; the account keeps a memo, never the secret.

const TEAMS = 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect';
const verifier = 'v'.repeat(50);
let env;
beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

const register = (body, auth = 'alice') => call(env, 'POST', '/api/v1/oauth-clients', { auth, body });
const token = params => worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }), env).then(async r => ({ status: r.status, body: await r.json() }));

describe('client presets', () => {
  it('match each product\'s redirect shape and nothing around it', () => {
    const at = id => clientPreset(id);
    expect(presetAllows(at('teams-developer-portal'), TEAMS)).toBe(true);
    expect(presetAllows(at('teams-developer-portal'), `${TEAMS}x`)).toBe(false);
    expect(presetAllows(at('copilot-studio'), 'https://global.consent.azure-apim.net/redirect/cr6ab_mcp-5f2e')).toBe(true);
    expect(presetAllows(at('copilot-studio'), 'https://global.consent.azure-apim.net/redirect/')).toBe(false);
    expect(presetAllows(at('copilot-studio'), 'https://global.consent.azure-apim.net/redirect/a/b')).toBe(false);
    expect(presetAllows(at('copilot-studio'), 'https://global.consent.azure-apim.net/redirect/a?x=1')).toBe(false);
    expect(presetAllows(at('power-platform'), 'https://global.consent.azure-apim.net/redirect')).toBe(true);
    expect(presetAllows(at('power-platform'), 'https://global.consent.azure-apim.net/redirect/shared-dba-5f2e')).toBe(true);
    expect(presetAllows(at('power-platform'), 'https://global.consent.azure-apim.net/redirectx')).toBe(false);
    expect(presetAllows(at('looker-studio'), 'https://script.google.com/macros/d/1AbC_d-9/usercallback')).toBe(true);
    expect(presetAllows(at('looker-studio'), 'https://script.google.com/macros/d/usercallback')).toBe(false);
    expect(presetAllows(at('looker-studio'), 'https://script.google.com/macros/d/1AbC/exec')).toBe(false);
    expect(presetAllows(at('firebase'), 'https://demo-app-123.firebaseapp.com/__/auth/handler')).toBe(true);
    expect(presetAllows(at('firebase'), 'https://demo-app-123.web.app/__/auth/handler')).toBe(true);
    expect(presetAllows(at('firebase'), 'https://sub.demo-app.firebaseapp.com/__/auth/handler')).toBe(false);
    expect(presetAllows(at('firebase'), 'https://demo-app.firebaseapp.com/__/auth/other')).toBe(false);
    expect(presetAllows(at('firebase'), 'https://demo-app.firebaseapp.com/__/auth/handler?x=1')).toBe(false);
    expect(presetAllows(at('firebase'), 'http://demo-app.firebaseapp.com/__/auth/handler')).toBe(false);
    expect(presetAllows(at('other'), 'https://example.com/cb')).toBe(true);
    expect(new Set(CLIENT_PRESETS.map(p => p.id)).size).toBe(CLIENT_PRESETS.length);
  });
});

describe('registered clients (VX6)', () => {
  it('registers a confidential client that signs in like a DCR one, and lists it with its connection', async () => {
    const reg = await register({ name: 'Teams agent', preset: 'teams-developer-portal' });
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ name: 'Teams agent', preset: 'teams-developer-portal', redirect_uris: [TEAMS], token_endpoint_auth_method: 'client_secret_post', client_secret_expires_at: 0 });
    expect(reg.body.id).toMatch(/^ocl_/);
    expect(reg.body.client_id).toMatch(/^dbamcp_/);
    expect(reg.body.client_secret).toMatch(/^dbacs_/);
    expect(reg.body.endpoints).toMatchObject({ token_endpoint: `${ORIGIN}/oauth/token`, resources: { mcp: `${ORIGIN}/mcp`, gateway: `${ORIGIN}/mcp/all` } });
    const { client_id, client_secret } = reg.body;

    let list = await call(env, 'GET', '/api/v1/oauth-clients', { auth: 'alice' });
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id: reg.body.id, client_id, connection: null });
    expect(JSON.stringify(list.body)).not.toContain(client_secret);
    expect(list.body.presets.map(p => p.id)).toContain('copilot-studio');
    // Another account sees none of it.
    expect((await call(env, 'GET', '/api/v1/oauth-clients', { auth: 'bob' })).body.items).toEqual([]);

    // The client signs in at the token endpoint with its secret and PKCE.
    const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id, redirect_uri: TEAMS, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource: 'https://hashbin.org/mcp', approve: true } });
    expect(approved.status).toBe(200);
    const code = new URL(approved.body.redirect).searchParams.get('code');
    const params = { grant_type: 'authorization_code', code, redirect_uri: TEAMS, code_verifier: verifier, resource: 'https://hashbin.org/mcp', client_id };
    expect((await token(params)).body.error).toBe('invalid_client');
    const ok = await token({ ...params, client_secret });
    expect(ok.status).toBe(200);
    list = await call(env, 'GET', '/api/v1/oauth-clients', { auth: 'alice' });
    expect(list.body.items[0].connection).toMatchObject({ sites: ['hashbin.org'] });
    expect(list.body.items[0].connection.cid).toMatch(/^crd_/);

    // Forgetting the memo leaves the client working for whoever connected it.
    expect((await call(env, 'DELETE', `/api/v1/oauth-clients/${reg.body.id}`, { auth: 'bob' })).status).toBe(404);
    expect((await call(env, 'DELETE', `/api/v1/oauth-clients/${reg.body.id}`, { auth: 'alice' })).body).toMatchObject({ forgotten: reg.body.id });
    expect((await call(env, 'GET', '/api/v1/oauth-clients', { auth: 'alice' })).body.items).toEqual([]);
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(client_id)}`)).body).toMatchObject({ confidential: true });
  });

  it('checks redirects against the chosen product and takes any https one under Other', async () => {
    const bad = await register({ name: 'Studio', preset: 'copilot-studio', redirect_uris: ['https://evil.example/redirect/x'] });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('invalid_redirect_uri');
    expect((await register({ name: 'Studio', preset: 'copilot-studio' })).body.code).toBe('invalid_redirect_uri');
    expect((await register({ name: 'x', preset: 'nope' })).body.code).toBe('invalid_preset');
    expect((await register({ name: '', preset: 'other', redirect_uris: ['https://a.example/cb'] })).body.code).toBe('invalid_name');
    expect((await register({ name: 'x', preset: 'other', redirect_uris: ['http://a.example/cb'] })).body.code).toBe('invalid_redirect_uri');
    expect((await register({ name: 'x', preset: 'other', redirect_uris: ['https://a.example/cb'], token_endpoint_auth_method: 'none' })).body.code).toBe('invalid_client_metadata');
    const studio = await register({ name: 'Studio', preset: 'copilot-studio', redirect_uris: ['https://global.consent.azure-apim.net/redirect/cr6ab_dba'], token_endpoint_auth_method: 'client_secret_basic' });
    expect(studio.status).toBe(201);
    expect(studio.body.token_endpoint_auth_method).toBe('client_secret_basic');
    const other = await register({ name: 'Foundry agent', preset: 'other', redirect_uris: ['https://agents.example/oauth/cb'] });
    expect(other.status).toBe(201);
  });

  it('may name its resource, for products that send none (Power Platform)', async () => {
    const PP = 'https://global.consent.azure-apim.net/redirect/shared-dba-gateway-5f2e';
    expect((await register({ name: 'x', preset: 'power-platform', redirect_uris: [PP], resource: 'https://evil.example/mcp' })).body.code).toBe('invalid_target');
    const reg = await register({ name: 'Flows', preset: 'power-platform', redirect_uris: [PP], resource: `${ORIGIN}/mcp/all` });
    expect(reg.status).toBe(201);
    expect(reg.body.resource).toBe(`${ORIGIN}/mcp/all`);
    expect(reg.body.endpoints.resources['hashbin.org']).toBe('https://hashbin.org/mcp');
    const { client_id, client_secret } = reg.body;
    expect((await call(env, 'GET', '/api/v1/oauth-clients', { auth: 'alice' })).body.items[0].resource).toBe(`${ORIGIN}/mcp/all`);
    // The consent page and the authorization use the client's resource when the request has none.
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(client_id)}`)).body).toMatchObject({ resource: `${ORIGIN}/mcp/all`, connector: { gateway: true } });
    const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id, redirect_uri: PP, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', approve: true } });
    expect(approved.status).toBe(200);
    const code = new URL(approved.body.redirect).searchParams.get('code');
    const issued = await token({ grant_type: 'authorization_code', code, redirect_uri: PP, code_verifier: verifier, client_id, client_secret });
    expect(issued.status).toBe(200);
    const list = await call(env, 'GET', '/api/v1/oauth-clients', { auth: 'alice' });
    expect(list.body.items[0].connection.sites.length).toBeGreaterThan(1);
    // A request that names a resource still gets the one it names.
    const named = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id, redirect_uri: PP, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource: `${ORIGIN}/mcp`, approve: true } });
    expect(named.status).toBe(200);
  });

  it('signs users in with OIDC code flow for confidential clients such as Firebase Identity Platform (GO11)', async () => {
    const FB = 'https://demo-app.firebaseapp.com/__/auth/handler';
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 1_000_000 } });
    const reg = await register({ name: 'Demo Firebase app', preset: 'firebase', redirect_uris: [FB] }, 'alice');
    expect(reg.status).toBe(201);
    const { client_id, client_secret } = reg.body;
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(client_id)}`)).body).toMatchObject({ confidential: true, oidc_capable: true });

    // Confidential OIDC without PKCE (how Firebase Identity Platform runs the code flow):
    const beforeAlice = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const beforeBob = (await call(env, 'GET', '/api/v1/account', { auth: 'bob' })).body.balance_microdollars;
    const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'bob', body: { client_id, redirect_uri: FB, response_type: 'code', scope: 'openid profile', state: 'st1', nonce: 'n-fb', approve: true } });
    expect(approved.status).toBe(200);
    const code = new URL(approved.body.redirect).searchParams.get('code');
    expect(code).toMatch(/^dbac_/);

    // Wrong or missing client_secret is refused with 401 invalid_client.
    expect((await token({ grant_type: 'authorization_code', code, redirect_uri: FB, client_id, client_secret: 'dbacs_wrong' })).status).toBe(401);
    expect((await token({ grant_type: 'authorization_code', code, redirect_uri: FB, client_id })).status).toBe(401);

    // Valid secret exchanges for a signed OIDC id_token + access_token; login is billed to client owner (alice), not bob.
    const issued = await token({ grant_type: 'authorization_code', code, redirect_uri: FB, client_id, client_secret });
    expect(issued.status).toBe(200);
    expect(issued.body.id_token).toBeTruthy();
    expect(issued.body.access_token).toBeTruthy();
    const { header } = decodeJws(issued.body.id_token);
    const key = (await call(env, 'GET', '/.well-known/jwks.json')).body.keys.find(k => k.kid === header.kid);
    const verified = await verifyJws(issued.body.id_token, key);
    expect(verified.payload).toMatchObject({ iss: ORIGIN, sub: 'bob', aud: client_id, nonce: 'n-fb', acct: 'bob' });

    const userinfo = await call(env, 'GET', '/oauth/userinfo', { headers: { Authorization: `Bearer ${issued.body.access_token}` } });
    expect(userinfo.status).toBe(200);
    expect(userinfo.body).toMatchObject({ sub: 'bob', acct: 'bob' });

    const afterAlice = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const afterBob = (await call(env, 'GET', '/api/v1/account', { auth: 'bob' })).body.balance_microdollars;
    expect(afterAlice).toBe(beforeAlice - price('login'));
    expect(afterBob).toBe(beforeBob);

    // When PKCE S256 is also sent, it is enforced at /oauth/token.
    const pkceApproved = await call(env, 'POST', '/oauth/authorize', { auth: 'bob', body: { client_id, redirect_uri: FB, response_type: 'code', scope: 'openid', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', approve: true } });
    const pkceCode = new URL(pkceApproved.body.redirect).searchParams.get('code');
    expect((await token({ grant_type: 'authorization_code', code: pkceCode, redirect_uri: FB, client_id, client_secret })).body.error).toBe('invalid_grant');
    // Code was consumed on first attempt; fresh code with matching verifier succeeds.
    const pkceApproved2 = await call(env, 'POST', '/oauth/authorize', { auth: 'bob', body: { client_id, redirect_uri: FB, response_type: 'code', scope: 'openid', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', approve: true } });
    const pkceCode2 = new URL(pkceApproved2.body.redirect).searchParams.get('code');
    const pkceOk = await token({ grant_type: 'authorization_code', code: pkceCode2, redirect_uri: FB, client_id, client_secret, code_verifier: verifier });
    expect(pkceOk.status).toBe(200);
    expect(pkceOk.body.id_token).toBeTruthy();

    // Anonymous /oauth/register confidential clients have no owner and cannot bypass PKCE or bill logins.
    const dcr = await call(env, 'POST', '/oauth/register', { body: { client_name: 'Anon', redirect_uris: [FB], token_endpoint_auth_method: 'client_secret_post' } });
    expect(dcr.status).toBe(201);
    const anonNoPkce = await call(env, 'POST', '/oauth/authorize', { auth: 'bob', body: { client_id: dcr.body.client_id, redirect_uri: FB, response_type: 'code', scope: 'openid', approve: true } });
    expect(anonNoPkce.status).toBe(400);
    expect(anonNoPkce.body.code).toBe('invalid_request');
  });

  it('needs a dashboard session', async () => {
    const key = await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'k', scopes: ['account:read'] } });
    const viaKey = await call(env, 'GET', '/api/v1/oauth-clients', { headers: { Authorization: `ApiKey ${key.body.secret}` } });
    expect(viaKey.status).toBe(403);
  });
});
