import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { sha256b64u } from '../packages/verify/src/index.js';
import { clearCimdCache, isCimdClientId } from './auth/cimd.js';
import { redirectMatches } from './auth/known-clients.js';

// task B17 VX6 (todo/vendor_integrations.md §4, todo/anthropic_integration.md §5.1,
// todo/openai_integration.md §6.1): Client ID Metadata Documents, the known-client registry,
// loopback redirects on any port, offline_access and CIMD in discovery.

const verifier = 'v'.repeat(50);
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CHATGPT = 'https://chatgpt.com/oauth/client.json';
let env; let challenge; let docs; let fetches;
beforeEach(async () => {
  clearCimdCache();
  env = await testEnv(); challenge = await sha256b64u(verifier);
  docs = new Map(); fetches = [];
  env.CIMD_FETCH = async url => { fetches.push(String(url)); const doc = docs.get(String(url)); return doc ? new Response(JSON.stringify(doc), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } }) : new Response('nope', { status: 404 }); };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

const form = params => worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }), env).then(async r => ({ status: r.status, body: await r.json() }));
const authorize = (client_id, redirect_uri, extra = {}) => call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id, redirect_uri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: `${ORIGIN}/mcp`, approve: true, ...extra } });

describe('Client ID Metadata Documents', () => {
  it('discovery advertises CIMD and offline_access', async () => {
    const server = (await call(env, 'GET', '/.well-known/oauth-authorization-server')).body;
    expect(server).toMatchObject({ client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'] });
    expect(server.scopes_supported).toContain('offline_access');
    // Some MCP clients ask for every scope listed (todo/openai_integration.md); sites that sign people in may ask for it.
    expect(server.scopes_supported).not.toContain('email');
    expect((await call(env, 'GET', '/.well-known/openid-configuration')).body.scopes_supported).toEqual(expect.arrayContaining(['email', 'github']));
  });

  it('Claude connects with its CIMD client id; the token endpoint makes no fetch', async () => {
    docs.set(CLAUDE, { client_id: CLAUDE, client_name: 'Something else', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' });
    const described = await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLAUDE)}`);
    expect(described.body).toMatchObject({ client_name: 'Claude', registration: 'cimd', known: { id: 'claude', vendor: 'Anthropic' }, redirect_hosts: ['claude.ai'], loopback_only: false });
    const approved = await authorize(CLAUDE, 'https://claude.ai/api/mcp/auth_callback', { scope: 'account:read offline_access' });
    expect(approved.status).toBe(200);
    const redirect = new URL(approved.body.redirect);
    expect(redirect.searchParams.get('iss')).toBe(ORIGIN);
    const before = fetches.length;
    const tokens = await form({ grant_type: 'authorization_code', code: redirect.searchParams.get('code'), client_id: CLAUDE, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier, resource: `${ORIGIN}/mcp` });
    expect(tokens.status).toBe(200);
    expect(tokens.body.scope).toBe('account:read');
    expect(tokens.body.refresh_token).toMatch(/^dbar_/);
    const refreshed = await form({ grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CLAUDE });
    expect(refreshed.status).toBe(200);
    expect(fetches.length).toBe(before);
  });

  // The documents the vendors served on 2026-11-30 (live check, docs/ops/live-checks.md §1.1).
  it('accepts the vendors\' live documents: ChatGPT (private_key_jwt with none), Claude Code (loopback), the dba CLI', async () => {
    docs.set(CHATGPT, { client_id: CHATGPT, client_uri: 'https://chatgpt.com/', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'], token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'], response_types: ['code'], client_name: 'ChatGPT', token_endpoint_auth_signing_alg: 'RS256', jwks_uri: 'https://chatgpt.com/oauth/jwks.json' });
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CHATGPT)}`)).body).toMatchObject({ client_name: 'ChatGPT', registration: 'cimd', known: { id: 'chatgpt' }, confidential: false });
    const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const code = new URL((await authorize(CHATGPT, redirect)).body.redirect).searchParams.get('code');
    // A client assertion is verified when sent (src/client-assertion.test.js): a junk one is refused,
    // and the code is not spent, so the same request without one goes through (PKCE binds the code).
    const assertion = { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: 'e30.e30.sig' };
    const params = { grant_type: 'authorization_code', code, client_id: CHATGPT, redirect_uri: redirect, code_verifier: verifier, resource: `${ORIGIN}/mcp` };
    expect((await form({ ...params, ...assertion })).body.error).toBe('invalid_client');
    const tokens = await form(params);
    expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);

    const claudeCode = 'https://claude.ai/oauth/claude-code-client-metadata';
    docs.set(claudeCode, { client_id: claudeCode, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'none' });
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(claudeCode)}`)).body).toMatchObject({ client_name: 'Claude Code', known: { id: 'claude-code' }, loopback_only: true });
    expect((await authorize(claudeCode, 'http://localhost:51234/callback')).status).toBe(200);
    expect((await authorize(claudeCode, 'http://evil.example:51234/callback')).status).toBe(400);

    // DBA's own document comes from its static assets, never a fetch of its own origin.
    const cli = 'https://devicebasedauth.org/clients/dba-cli.json';
    const served = readFileSync(new URL('../frontend/clients/dba-cli.json', import.meta.url), 'utf8');
    env.ISSUER = 'https://devicebasedauth.org';
    env.ASSETS = { fetch: async request => new URL(request.url).pathname === '/clients/dba-cli.json' ? new Response(served, { headers: { 'Content-Type': 'application/json' } }) : new Response('nope', { status: 404 }) };
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(cli)}`)).body).toMatchObject({ client_name: 'dba CLI', known: { id: 'dba-cli' }, loopback_only: true });
    expect(fetches).not.toContain(cli);
    // A document that names only another method is still refused.
    const other = 'https://agent.example/oauth/client.json';
    docs.set(other, { client_id: other, redirect_uris: ['https://agent.example/cb'], token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['private_key_jwt'] });
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(other)}`)).body.code).toBe('invalid_client');
  });

  it('caches documents by max-age', async () => {
    docs.set(CHATGPT, { client_id: CHATGPT, redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] });
    await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CHATGPT)}`);
    await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CHATGPT)}`);
    expect(fetches.filter(u => u === CHATGPT)).toHaveLength(1);
  });

  it('refuses documents that do not describe themselves, confidential clients and known clients with other redirects', async () => {
    const other = 'https://agent.example/oauth/client.json';
    docs.set(other, { client_id: 'https://elsewhere.example/client.json', redirect_uris: ['https://agent.example/cb'] });
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(other)}`)).status).toBe(404);
    docs.set(other, { client_id: other, redirect_uris: ['https://agent.example/cb'], token_endpoint_auth_method: 'client_secret_basic' });
    clearCimdCache();
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(other)}`)).status).toBe(404);
    docs.set(CHATGPT, { client_id: CHATGPT, redirect_uris: ['https://evil.example/steal'] });
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CHATGPT)}`)).status).toBe(404);
    docs.set(other, { client_id: other, client_name: 'Agent X', redirect_uris: ['https://agent.example/cb'] });
    clearCimdCache();
    const ok = await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(other)}`);
    expect(ok.body).toMatchObject({ client_name: 'Agent X', known: null, registration: 'cimd' });
    expect((await authorize(other, 'https://agent.example/other')).body.code).toBe('invalid_redirect_uri');
  });

  it('never fetches local, IP-literal or non-https client ids', () => {
    for (const id of ['http://claude.ai/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://localhost/x', 'https://intranet/x', 'https://printer.local/x', 'https://a.example:8443/x', 'https://a.example/', 'https://u:p@a.example/x']) expect(isCimdClientId(id), id).toBe(false);
    expect(isCimdClientId(CLAUDE)).toBe(true);
  });
});

describe('loopback redirects', () => {
  it('match on any port and any loopback host name, same path', () => {
    expect(redirectMatches('http://127.0.0.1:3334/callback', 'http://localhost:51234/callback')).toBe(true);
    expect(redirectMatches('http://localhost/callback', 'http://[::1]:9/callback')).toBe(true);
    expect(redirectMatches('http://127.0.0.1:3334/callback', 'http://127.0.0.1:3334/other')).toBe(false);
    expect(redirectMatches('https://app.example/cb', 'https://app.example:444/cb')).toBe(false);
    expect(redirectMatches('http://127.0.0.1/cb', 'http://evil.example/cb')).toBe(false);
  });

  it('a Claude Code style client registered with one port completes on another', async () => {
    const reg = await call(env, 'POST', '/oauth/register', { body: { client_name: 'Claude Code', redirect_uris: ['http://localhost:7777/callback'] } });
    const { client_id } = reg.body;
    expect((await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(client_id)}`)).body).toMatchObject({ loopback_only: true, registration: 'dcr' });
    const approved = await authorize(client_id, 'http://127.0.0.1:53111/callback');
    expect(approved.status).toBe(200);
    const code = new URL(approved.body.redirect).searchParams.get('code');
    const tokens = await form({ grant_type: 'authorization_code', code, client_id, redirect_uri: 'http://127.0.0.1:53111/callback', code_verifier: verifier });
    expect(tokens.status).toBe(200);
    // The token request must name the redirect the code was sent to.
    const again = await authorize(client_id, 'http://127.0.0.1:53111/callback');
    const other = await form({ grant_type: 'authorization_code', code: new URL(again.body.redirect).searchParams.get('code'), client_id, redirect_uri: 'http://127.0.0.1:1/callback', code_verifier: verifier });
    expect(other.body.error).toBe('invalid_grant');
  });
});
