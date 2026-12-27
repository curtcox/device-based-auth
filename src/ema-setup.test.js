import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, ORIGIN, requestToken, refusedScope } from '../test-utils/env.js';
import { fakeOidcIssuer } from '../test-utils/fakes/oidc-issuer.js';
import { sha256b64u, decodeJws } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { price } from './utils/pricing.js';
import { MINUTE } from './utils/time.js';

// task B17 VX6, AN10: Enterprise Managed Auth express setup. Claude's own client, at its exact
// redirect, may be granted ema_issuer:manage on DBA's consent page, and with that token PUT the
// organization's Claude issuer to ema_setup_endpoint. No other client, key or device can. Claude names
// the connector its admin set up from: DBA's own, a built-in site's or a registered one (^ema-any-site).

const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const OTHER = 'https://agent.example/oauth/client.json';
const ISSUER = 'https://identity.anthropic.com/issuers/org_0123456789';
const PORTAL = 'https://portal.example/mcp';
const CONNECTORS = [['DBA itself', `${ORIGIN}/mcp`], ['the gateway', `${ORIGIN}/mcp/all`], ['a built-in site', 'https://hashbin.org/mcp'], ['a registered site', PORTAL]];
const verifier = 'v'.repeat(50);
let env;

beforeEach(async () => {
  clearCimdCache();
  env = await testEnv({ DOMAIN_FETCH: async () => Response.json({ account: 'bob' }) });
  const docs = new Map([[CLAUDE, { client_id: CLAUDE, redirect_uris: [CALLBACK] }], [OTHER, { client_id: OTHER, redirect_uris: ['https://agent.example/cb'] }]]);
  env.CIMD_FETCH = async url => docs.has(String(url)) ? Response.json(docs.get(String(url))) : new Response('nope', { status: 404 });
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  const portal = await call(env, 'POST', '/api/v1/audiences', { auth: 'bob', body: { name: 'portal.example', namespace: 'portal', catalog: [{ action: 'portal:reports:read', description: 'Read reports' }], connector: { mcp_url: PORTAL, default_actions: ['portal:reports:read'] } } });
  expect(portal.status, JSON.stringify(portal.body)).toBe(200);
});

const authorize = async (owner, client_id, redirect_uri, scope, resource = `${ORIGIN}/mcp`) => call(env, 'POST', '/oauth/authorize', { auth: owner, body: { client_id, redirect_uri, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource, approve: true, scope } });
async function claudeToken(owner = 'alice', scope = 'ema_issuer:manage', resource = `${ORIGIN}/mcp`) {
  const approved = await authorize(owner, CLAUDE, CALLBACK, scope, resource);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const tokens = await requestToken(env, { grant_type: 'authorization_code', code, client_id: CLAUDE, redirect_uri: CALLBACK, code_verifier: verifier, resource });
  expect(tokens.status).toBe(200);
  return tokens.body;
}
const setup = (token, ema_issuer = ISSUER) => call(env, 'PUT', '/api/v1/ema/issuer', { auth: `Bearer ${token}`, body: { ema_issuer } });

describe('EMA express setup (AN10)', () => {
  it('discovery names the setup endpoint and the scope; the consent page explains it to Claude only', async () => {
    const server = (await call(env, 'GET', '/.well-known/oauth-authorization-server')).body;
    expect(server.ema_setup_endpoint).toBe(`${ORIGIN}/api/v1/ema/issuer`);
    expect(server.scopes_supported).toContain('ema_issuer:manage');
    const claude = (await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLAUDE)}`)).body;
    expect(claude.scopes['ema_issuer:manage']).toMatch(/Enterprise Managed Auth/);
    const other = (await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(OTHER)}`)).body;
    expect(other.scopes['ema_issuer:manage']).toBeUndefined();
    const atSite = (await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLAUDE)}&resource=${encodeURIComponent(PORTAL)}`)).body;
    expect(atSite).toMatchObject({ connector: { site: 'portal.example' }, scopes: { 'ema_issuer:manage': claude.scopes['ema_issuer:manage'] } });
  });

  it.each(CONNECTORS)('Claude sets it up from the connector of %s, which connects nothing there', async (_name, resource) => {
    const tokens = await claudeToken('alice', 'ema_issuer:manage offline_access', resource);
    expect(tokens).toEqual({ access_token: expect.any(String), token_type: 'Bearer', expires_in: 300, scope: 'ema_issuer:manage', ema_setup_endpoint: `${ORIGIN}/api/v1/ema/issuer` });
    // Good at DBA for the setup alone, whatever site Claude named.
    expect(decodeJws(tokens.access_token).payload).toMatchObject({ aud: `${ORIGIN}/mcp`, scope: 'ema_issuer:manage' });
    expect((await call(env, 'GET', '/api/v1/account', { auth: `Bearer ${tokens.access_token}` })).status).toBe(403);
    expect((await setup(tokens.access_token)).body).toMatchObject({ issuer: ISSUER, created: true });
    expect((await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items).toEqual([]);
  });

  it('its record goes when the token ends, and an ordinary key stays', async () => {
    await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'mine', scopes: ['account:read'] } });
    await claudeToken();
    const names = async () => (await call(env, 'GET', '/api/v1/keys', { auth: 'alice' })).body.items.map(k => k.name).sort();
    expect(await names()).toEqual(['Claude (auto-connect setup)', 'mine']);
    const account = env.ACCOUNTS.get('alice');
    const later = Date.now() + 5 * MINUTE + 1;
    const wake = await account.pruneShortLived(later);
    expect(await names()).toEqual(['mine']);
    expect(wake === null || Number.isFinite(wake)).toBe(true);
  });

  it('then an assertion from the organization reaches a registered site already connected', async () => {
    const claude = await fakeOidcIssuer({ issuer: ISSUER, alg: 'ES256' });
    env.PROVIDER_FETCH = claude.fetcher;
    const { storage } = env.ACCOUNTS.get('alice');
    await storage.put('profile', { ...(await storage.get('profile')), email: 'alice@example.com', email_source: 'verified' });
    await setup((await claudeToken('alice', 'ema_issuer:manage', PORTAL)).access_token);
    const exchange = async (claims = {}, extra = {}) => requestToken(env, { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', client_id: CLAUDE, assertion: await claude.token({ aud: ORIGIN, client_id: CLAUDE, sub: 'u-1', email: 'alice@example.com', resource: PORTAL, ...claims }, { typ: 'oauth-id-jag+jwt' }), ...extra });
    // The setup connected nothing: the person allows the site once.
    expect((await exchange()).body).toMatchObject({ error: 'invalid_grant', error_description: expect.stringContaining('consent screen') });
    await claudeToken('alice', 'reports:read', PORTAL);
    const answer = await exchange({}, { resource: PORTAL });
    expect(answer.body).toMatchObject({ expires_in: 900, scope: 'portal:reports:read' });
    expect(decodeJws(answer.body.access_token).payload).toMatchObject({ acct: 'alice', aud: ['portal.example'], svc: 'connector' });
    // The assertion's own claim fails as the assertion does; the request's parameter has a code of its own.
    expect((await exchange({ resource: 'https://unknown.example/mcp' })).body.error).toBe('invalid_grant');
    expect((await exchange({}, { resource: 'https://unknown.example/mcp' })).body.error).toBe('invalid_target');
  });

  it('Claude registers the organization issuer once; the same issuer again is free', async () => {
    const tokens = await claudeToken();
    expect(tokens.scope).toBe('ema_issuer:manage');
    const first = await setup(tokens.access_token);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ issuer: ISSUER, kind: 'claude', created: true, cost_microdollars: price('trust_change') });
    const again = await setup(tokens.access_token);
    expect(again.body).toMatchObject({ created: false, cost_microdollars: 0 });
    const listed = await call(env, 'GET', '/api/v1/assertion-issuers', { auth: 'alice' });
    expect(listed.body.items.map(i => i.issuer)).toEqual([ISSUER]);
  });

  it('makes it the only trusted issuer, freeing the others for whoever runs them', async () => {
    const add = (issuer, auth = 'alice') => call(env, 'POST', '/api/v1/assertion-issuers', { auth, body: { issuer } });
    for (const issuer of ['https://idp.example.com', `${ISSUER}old`]) expect((await add(issuer)).status).toBe(200);
    expect((await setup((await claudeToken()).access_token)).body).toMatchObject({ created: true, replaced: expect.arrayContaining(['https://idp.example.com', `${ISSUER}old`]) });
    const listed = async () => (await call(env, 'GET', '/api/v1/assertion-issuers', { auth: 'alice' })).body.items.map(i => i.issuer);
    expect(await listed()).toEqual([ISSUER]);
    expect((await add('https://idp.example.com', 'bob')).status).toBe(200);
    // Added by hand, one stands beside the others; running the setup again leaves Claude's alone.
    await add('https://second.example.com');
    expect((await setup((await claudeToken()).access_token)).body).toMatchObject({ created: false, cost_microdollars: 0, replaced: ['https://second.example.com'] });
    expect(await listed()).toEqual([ISSUER]);
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.filter(e => e.replaced).map(e => [e.type, e.replaced.length]);
    expect(audit.sort()).toEqual([['assertion_issuer.added', 2], ['assertion_issuer.kept', 1]]);
  });

  it('changes nothing when it refuses', async () => {
    await call(env, 'POST', '/api/v1/assertion-issuers', { auth: 'alice', body: { issuer: 'https://idp.example.com' } });
    await setup((await claudeToken('bob')).access_token);
    // Claude shows error_description to the admin, and knows this code.
    expect(await setup((await claudeToken()).access_token)).toMatchObject({ status: 409, body: { error: 'issuer_in_use', code: 'issuer_registered_elsewhere', error_description: expect.stringContaining('Another devicebasedauth.org account') } });
    expect(await setup((await claudeToken()).access_token, 'https://idp.example.com')).toMatchObject({ status: 400, body: { error: 'invalid_issuer', error_description: expect.stringContaining('Claude issuer') } });
    expect((await call(env, 'GET', '/api/v1/assertion-issuers', { auth: 'alice' })).body.items.map(i => i.issuer)).toEqual(['https://idp.example.com']);
  });

  it('refuses other issuers, issuers registered elsewhere, and tokens without the scope', async () => {
    const tokens = await claudeToken();
    expect((await setup(tokens.access_token, 'https://idp.example.com')).body.code).toBe('invalid_issuer');
    expect((await setup(tokens.access_token, `${ISSUER}?x=1`)).body.code).toBe('invalid_issuer');
    const bob = await claudeToken('bob');
    expect((await setup(bob.access_token)).status).toBe(200);
    expect((await setup(tokens.access_token)).body.code).toBe('issuer_registered_elsewhere');
    const plain = await claudeToken('alice', 'account:read');
    expect((await setup(plain.access_token)).status).toBe(403);
    expect((await call(env, 'PUT', '/api/v1/ema/issuer', { auth: 'alice', body: { ema_issuer: ISSUER } })).status).toBe(403);
  });

  it('only Claude\'s client may ask for the scope, alone, for a connector there is, and the app is told', async () => {
    for (const [, resource] of CONNECTORS) {
      expect(refusedScope(await authorize('alice', OTHER, 'https://agent.example/cb', 'ema_issuer:manage', resource))).toBe('This app has no such permission: ema_issuer:manage');
      // Beside other scopes it is one that no site has: an ordinary connection never carries it.
      expect(refusedScope(await authorize('alice', CLAUDE, CALLBACK, 'ema_issuer:manage account:read', resource))).toMatch(/has no such permission: ema_issuer:manage/);
    }
    expect((await authorize('alice', CLAUDE, CALLBACK, 'ema_issuer:manage', 'https://unknown.example/mcp')).body.code).toBe('invalid_target');
    const key = await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'k', scopes: ['ema_issuer:manage'] } });
    expect(key.status).toBe(400);
  });

  it('answers prices_pending when D37 prices are turned off', async () => {
    const tokens = await claudeToken();
    env.ENVIRONMENT = 'production'; env.PROVIDER_FLAGS = '{"d37_prices":false}';
    const answer = await setup(tokens.access_token);
    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe('prices_pending');
  });
});
