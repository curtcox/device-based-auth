import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { sha256b64u } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { price } from './utils/pricing.js';

// STATUS B17 VX6, AN10: Enterprise Managed Auth express setup. Claude's own client, at its exact
// redirect, may be granted ema_issuer:manage on DBA's consent page, and with that token PUT the
// organization's Claude issuer to ema_setup_endpoint. No other client, key or device can.

const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const OTHER = 'https://agent.example/oauth/client.json';
const ISSUER = 'https://identity.anthropic.com/issuers/org_0123456789';
const verifier = 'v'.repeat(50);
let env;

beforeEach(async () => {
  clearCimdCache();
  env = await testEnv();
  const docs = new Map([[CLAUDE, { client_id: CLAUDE, redirect_uris: [CALLBACK] }], [OTHER, { client_id: OTHER, redirect_uris: ['https://agent.example/cb'] }]]);
  env.CIMD_FETCH = async url => docs.has(String(url)) ? Response.json(docs.get(String(url))) : new Response('nope', { status: 404 });
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});

const form = params => worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }), env).then(async r => ({ status: r.status, body: await r.json() }));
const authorize = async (owner, client_id, redirect_uri, scope) => call(env, 'POST', '/oauth/authorize', { auth: owner, body: { client_id, redirect_uri, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource: `${ORIGIN}/mcp`, approve: true, scope } });
async function claudeToken(owner = 'alice', scope = 'ema_issuer:manage') {
  const approved = await authorize(owner, CLAUDE, CALLBACK, scope);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const tokens = await form({ grant_type: 'authorization_code', code, client_id: CLAUDE, redirect_uri: CALLBACK, code_verifier: verifier, resource: `${ORIGIN}/mcp` });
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
    // The refreshed token keeps the scope (refreshes only narrow).
    const refreshed = await form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLAUDE, scope: 'ema_issuer:manage' });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.scope).toBe('ema_issuer:manage');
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

  it('only Claude\'s client may ask for the scope, and only on DBA\'s own resource', async () => {
    expect((await authorize('alice', OTHER, 'https://agent.example/cb', 'ema_issuer:manage')).body.code).toBe('invalid_scope');
    const connector = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CLAUDE, redirect_uri: CALLBACK, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', resource: 'https://hashbin.org/mcp', approve: true, scope: 'ema_issuer:manage' } });
    expect(connector.status).toBe(400);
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
