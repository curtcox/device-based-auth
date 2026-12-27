import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, meter, ORIGIN, requestToken, refusedScope } from '../test-utils/env.js';
import { sha256b64u, createSiteAuth, decodeJws } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { clearConnectorSiteCache } from './services/audience-connectors.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';

// ^thirdparty-connectors: a registered audience names its own MCP server, and MCP clients connect
// to it through devicebasedauth.org with the same connector record, consent and Revoke as the
// first-party sites (spec/credential.md §6d).

const verifier = 'v'.repeat(50);
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const MCP = 'https://portal.example/mcp';
const CATALOG = [{ action: 'portal:reports:read', description: 'Read reports' }, { action: 'portal:reports:submit', description: 'Submit a report' }];
let env; let challenge;
const fetcher = (url, init) => worker.fetch(new Request(url, init), env);
beforeEach(async () => {
  clearCimdCache();
  env = await testEnv({ DOMAIN_FETCH: async url => Response.json({ account: /other\.example|mcp\.portal\.example/.test(String(url)) ? 'carol' : 'bob' }) });
  challenge = await sha256b64u(verifier);
  env.CIMD_FETCH = async url => String(url) === CLAUDE ? Response.json({ client_id: CLAUDE, redirect_uris: [CLAUDE_CB] }) : new Response('nope', { status: 404 });
  for (const who of ['alice', 'bob', 'carol']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});

const register = (body, auth = 'bob') => call(env, 'POST', '/api/v1/audiences', { auth, body: { name: 'portal.example', namespace: 'portal', catalog: CATALOG, ...body } });
async function connect(resource, scope) {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CLAUDE, redirect_uri: CLAUDE_CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource, approve: true, ...(scope ? { scope } : {}) } });
  if (approved.status !== 200 || approved.body.denied) return approved;
  return requestToken(env, { grant_type: 'authorization_code', code: new URL(approved.body.redirect).searchParams.get('code'), client_id: CLAUDE, redirect_uri: CLAUDE_CB, code_verifier: verifier, resource });
}
const portal = () => createSiteAuth({ issuer: ORIGIN, audience: 'portal.example', namespace: 'portal', scopes: ['reports:read', 'reports:submit'], linkedUser: async acct => `portal-${acct}`, fetch: fetcher, acceptConnectorTokens: true });
const bearer = token => new Request(MCP, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });

describe('connectors for registered audiences', () => {
  it('an audience names its MCP server; Claude connects with consent and the site verifies the token offline', async () => {
    expect((await register({ connector: { mcp_url: MCP, default_actions: ['portal:reports:read'] } })).status).toBe(200);
    expect((await call(env, 'GET', '/api/v1/audiences/portal.example')).body.connector).toEqual({ mcp_url: MCP, default_actions: ['portal:reports:read'] });

    const shown = (await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLAUDE)}&resource=${encodeURIComponent(MCP)}`)).body.connector;
    expect(shown).toMatchObject({ site: 'portal.example', third_party: true, default_actions: ['reports:read'], actions: { 'reports:read': 'Read reports', 'reports:submit': 'Submit a report' } });

    const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const before = await balance();
    const tokens = await connect(MCP);
    expect(tokens.status).toBe(200);
    expect(await balance()).toBe(before - price('issue'));
    expect(tokens.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'portal:reports:read' });
    expect(decodeJws(tokens.body.access_token).payload).toMatchObject({ aud: ['portal.example'], acct: 'alice', svc: 'connector', grants: [{ actions: ['portal:reports:read'] }] });
    const result = await portal().authenticate(bearer(tokens.body.access_token));
    expect(result).toMatchObject({ ok: true, kind: 'connector', userId: 'portal-alice', scopes: ['reports:read'] });

    // ChatGPT adds the sign-in scopes discovery lists: left out, and the answer says what was granted.
    const added = await connect(MCP, 'openid email offline_access portal:reports:read');
    expect(added.body).toMatchObject({ scope: 'portal:reports:read', refresh_token: expect.stringMatching(/^dbar_/) });
    expect(decodeJws(added.body.access_token).payload.grants).toEqual([expect.objectContaining({ actions: ['portal:reports:read'] })]);
    expect(refusedScope(await connect(MCP, 'email portal:reports:delete'))).toBe('portal.example has no such permission: portal:reports:delete');

    // Wider actions need a new consent; the refresh token keeps working for the site.
    const wider = await connect(MCP, 'reports:read reports:submit offline_access');
    expect(wider.body.scope).toBe('portal:reports:read portal:reports:submit');
    const refreshed = await requestToken(env, { grant_type: 'refresh_token', refresh_token: wider.body.refresh_token, client_id: CLAUDE, resource: MCP });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.scope).toBe('portal:reports:read portal:reports:submit');

    // A first-party site joins the same record, and the portal's grant stays.
    const hashbin = await connect('https://hashbin.org/mcp');
    expect(hashbin.status).toBe(200);
    const credentials = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items.filter(c => c.device?.kind === 'connector');
    expect(credentials).toHaveLength(1);
    expect(credentials[0].aud).toEqual(expect.arrayContaining(['portal.example', 'hashbin.org']));

    // Revoking the record ends the portal's tokens too.
    await call(env, 'DELETE', `/api/v1/credentials/${credentials[0].cid}`, { auth: 'alice' });
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: CLAUDE, resource: MCP })).status).toBe(400);
  });

  it('checks the connector: its own host, catalog defaults, one audience per URL', async () => {
    for (const connector of [{ mcp_url: 'https://elsewhere.example/mcp', default_actions: ['portal:reports:read'] }, { mcp_url: 'http://portal.example/mcp', default_actions: ['portal:reports:read'] },
      { mcp_url: MCP, default_actions: ['portal:other'] }, { mcp_url: MCP, default_actions: [] }, { mcp_url: `${MCP}?x=1`, default_actions: ['portal:reports:read'] }, { mcp_url: MCP, default_actions: ['portal:reports:read'], extra: 1 }])
      expect((await register({ connector })).body.code).toBe('invalid_connector');
    expect((await register({ connector: { mcp_url: 'https://mcp.portal.example/', default_actions: ['portal:reports:read'] } })).status).toBe(200);
    // Dropping a default action from the catalog is refused while the connector names it.
    expect((await call(env, 'PATCH', '/api/v1/audiences/portal.example', { auth: 'bob', body: { catalog: [CATALOG[1]] } })).body.code).toBe('invalid_connector');
    // Another audience cannot take an MCP URL in use (and could not name this host anyway).
    expect((await call(env, 'POST', '/api/v1/audiences', { auth: 'carol', body: { name: 'mcp.portal.example', namespace: 'mcpportal', catalog: [{ action: 'mcpportal:read', description: 'Read' }], connector: { mcp_url: 'https://mcp.portal.example/', default_actions: ['mcpportal:read'] } } })).body.code).toBe('mcp_url_taken');
    expect((await call(env, 'POST', '/api/v1/audiences', { auth: 'carol', body: { name: 'other.example', namespace: 'other', catalog: [{ action: 'other:read', description: 'Read' }], connector: { mcp_url: 'https://mcp.portal.example/', default_actions: ['other:read'] } } })).body.code).toBe('invalid_connector');
  });

  it('costs: a refresh naming the site, with a cold registry cache, still fits a token', async () => {
    await register({ connector: { mcp_url: MCP, default_actions: ['portal:reports:read'] } });
    const tokens = await connect(MCP);
    clearConnectorSiteCache(env);
    const m = meter(env);
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CLAUDE, resource: MCP })).status).toBe(200);
    const got = m.read();
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.token.doRequests);
    expect(got.rowWrites).toBeLessThanOrEqual(OPERATIONS.token.rowWrites);
  });

  it('a removed or moved connector is no longer a target', async () => {
    await register({ connector: { mcp_url: MCP, default_actions: ['portal:reports:read'] } });
    expect((await call(env, 'PATCH', '/api/v1/audiences/portal.example', { auth: 'bob', body: { connector: { mcp_url: 'https://portal.example/v2/mcp', default_actions: ['portal:reports:read'] } } })).status).toBe(200);
    expect((await connect(MCP)).body.code).toBe('invalid_target');
    expect((await connect('https://portal.example/v2/mcp')).status).toBe(200);
    expect((await call(env, 'PATCH', '/api/v1/audiences/portal.example', { auth: 'bob', body: { connector: null } })).status).toBe(200);
    expect((await call(env, 'GET', '/api/v1/audiences/portal.example')).body.connector).toBeUndefined();
    expect((await connect('https://portal.example/v2/mcp')).body.code).toBe('invalid_target');
  });
});
