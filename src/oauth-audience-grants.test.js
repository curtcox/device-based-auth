// An app connected over MCP OAuth changes only the sites its owner named at the consent, within a
// monthly limit (^oauth-audience-grants). Without names it gets no audiences:write at all.
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, worker, newDevice, ORIGIN } from '../test-utils/env.js';
import { sha256b64u } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';

const REDIRECT = 'https://app.example/oauth/callback';
const STAGING = 'staging.example.com';
const verifier = 'v'.repeat(50);
const desired = (extra = {}) => ({ name: STAGING, namespace: 'acme-staging', description: 'Acme (staging)', catalog: [{ action: 'acme-staging:report:submit', description: 'Submit a report' }], ...extra });
const perChange = price('audience') / 1e6;
let env; let client_id;

beforeEach(async () => {
  env = await testEnv({ DOMAIN_FETCH: async () => Response.json({ account: 'alice' }) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  client_id = (await call(env, 'POST', '/oauth/register', { body: { client_name: 'Agent', redirect_uris: [REDIRECT] } })).body.client_id;
});

const form = async params => (await worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id, ...params }) }), env)).json();
const allow = async (scope, choice = {}) => call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', scope, approve: true, ...choice } });

/** Connect the app; its tokens, and callers for the API and the MCP server that act with them. */
async function connect(scope, choice) {
  const allowed = await allow(scope, choice);
  expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
  const tokens = await form({ grant_type: 'authorization_code', code: new URL(allowed.body.redirect).searchParams.get('code'), redirect_uri: REDIRECT, code_verifier: verifier });
  const as = token => {
    const auth = `Bearer ${token}`;
    const mcp = (method, params) => call(env, 'POST', '/mcp', { auth, body: { jsonrpc: '2.0', id: 1, method, params } });
    return {
      api: (method, path, body) => call(env, method, path, { auth, body }), mcp,
      tools: async () => (await mcp('tools/list')).body.result.tools.map(t => t.name),
      tool: async (name, args) => JSON.parse((await mcp('tools/call', { name, arguments: args })).body.result.content[0].text)
    };
  };
  return { tokens, as, ...as(tokens.access_token) };
}

describe('an app allowed to change named sites', () => {
  it('registers and changes the named site, over MCP and REST, and no other', async () => {
    const app = await connect('account:read audiences:write', { audiences: [STAGING] });
    expect(app.tokens.scope).toBe('account:read audiences:write');
    expect(await app.tools()).toEqual(expect.arrayContaining(['plan_audience', 'apply_audience', 'setup_audience']));
    expect((await app.tool('apply_audience', { desired: desired() })).outcome).toBe('done');
    expect((await app.api('PATCH', `/api/v1/audiences/${STAGING}`, { description: 'Changed' })).body.description).toBe('Changed');

    const other = desired({ name: 'example.com', namespace: 'acme', catalog: [{ action: 'acme:report:submit', description: 'Submit a report' }] });
    const made = await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body: other });
    expect(made.body.name, JSON.stringify(made.body)).toBe('example.com');
    for (const [method, path, body] of [['PATCH', '/api/v1/audiences/example.com', { description: 'x' }], ['POST', '/api/v1/audiences', { name: 'other.example.com', namespace: 'acme-other' }], ['POST', '/api/v1/audiences/example.com/setup', {}], ['POST', '/api/v1/change-requests', { kind: 'account_events_on', params: { audience: 'example.com' } }]]) {
      const refused = await app.api(method, path, body);
      expect([refused.status, refused.body.code], path).toEqual([403, 'insufficient_scope']);
    }
    expect((await app.tool('apply_audience', { desired: { ...other, description: 'x' } })).code).toBe('insufficient_scope');
    expect((await call(env, 'GET', '/api/v1/audiences/example.com')).body.description).not.toBe('x');
  });

  it('keeps the names and the limit when it refreshes, and the owner sees both', async () => {
    const app = await connect('audiences:write', { audiences: [STAGING, STAGING], audience_limit_usd: 0.5 });
    const next = app.as((await form({ grant_type: 'refresh_token', refresh_token: app.tokens.refresh_token })).access_token);
    expect((await next.api('POST', '/api/v1/audiences', { name: 'other.example.com', namespace: 'acme-other' })).status).toBe(403);
    const [key] = (await call(env, 'GET', '/api/v1/keys', { auth: 'alice' })).body.items;
    expect(key).toMatchObject({ audiences: [STAGING], audience_limit_microdollars: 500_000 });
  });

  it('spends at most the monthly limit on changes', async () => {
    const app = await connect('audiences:write', { audiences: [STAGING], audience_limit_usd: perChange * 1.5 });
    expect((await app.api('POST', '/api/v1/audiences', desired())).body).toMatchObject({ name: STAGING, cost_microdollars: price('audience') });
    const over = await app.api('PATCH', `/api/v1/audiences/${STAGING}`, { description: 'again' });
    expect([over.status, over.body.code]).toEqual([402, 'credential_budget_reached']);
    // The owner's own changes do not count against it, and are not stopped by it.
    expect((await call(env, 'PATCH', `/api/v1/audiences/${STAGING}`, { auth: 'alice', body: { description: 'mine' } })).status).toBe(200);
  });

  it('cannot hand out more than it has through a credential it issues', async () => {
    const app = await connect('credentials:issue audiences:write', { audiences: [STAGING] });
    const device = await newDevice();
    const issue = actions => app.api('POST', '/api/v1/credentials', { public_jwk: device.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions }] });
    const refused = await issue(['dba:audiences:write']);
    expect([refused.status, refused.body.code]).toEqual([403, 'insufficient_scope']);
  });
});

describe('an app whose owner named no site', () => {
  it('gets its other permissions without audiences:write', async () => {
    const app = await connect('account:read audiences:write');
    expect(app.tokens.scope).toBe('account:read');
    const tools = await app.tools();
    expect(tools).toContain('get_audience');
    expect(tools).not.toContain('apply_audience');
    expect(tools).not.toContain('setup_audience');
    // Calling one anyway asks the client to send the owner back to name a site.
    const refused = await app.mcp('tools/call', { name: 'apply_audience', arguments: { desired: desired() } });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'insufficient_scope', scope: 'account:read audiences:write' });
  });

  it('is refused when it asked for nothing else, or when a name or limit cannot be used', async () => {
    const code = async choice => (await allow('audiences:write', choice)).body.code;
    expect(await code({})).toBe('audiences_required');
    expect(await code({ audiences: [] })).toBe('audiences_required');
    for (const audiences of ['staging.example.com', ['*'], ['https://example.com'], ['Example.com'], [5], Array(21).fill(STAGING)]) expect(await code({ audiences }), JSON.stringify(audiences)).toBe('invalid_audiences');
    for (const audience_limit_usd of [-1, '5', 2_000_000]) expect(await code({ audiences: [STAGING], audience_limit_usd }), String(audience_limit_usd)).toBe('invalid_audience_limit');
  });
});
