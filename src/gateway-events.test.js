import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN, runAlarms, meter } from '../test-utils/env.js';
import { sha256b64u, verifyStandardWebhook, newWebhookSecret } from '../packages/verify/src/index.js';
import { cleanEventCallbackUrl, deliverMcpEvent, MCP_EVENT_MAX_BYTES } from './services/mcp-events.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { unseal } from './services/sealing.js';

// STATUS B17 VX4(c) OA4 (todo/openai_integration.md §8): MCP Events on /mcp/all.

const CHATGPT = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_CB = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const GATEWAY = `${ORIGIN}/mcp/all`;

let env;
let hooks;
let hookSecret;
let rejectChallenge;

async function connectGateway(clientId, callback, scope, owner = 'alice') {
  const verifier = `v-${crypto.randomUUID()}-${'x'.repeat(20)}`;
  const approved = await call(env, 'POST', '/oauth/authorize', {
    auth: owner,
    body: {
      client_id: clientId, redirect_uri: callback, response_type: 'code',
      code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256',
      state: 's', resource: GATEWAY, approve: true, scope
    }
  });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const res = await worker.fetch(new Request(`${ORIGIN}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: verifier, client_id: clientId, resource: GATEWAY })
  }), env);
  expect(res.status).toBe(200);
  return (await res.json()).access_token;
}

const mcp = (token, method, params = {}) => call(env, 'POST', '/mcp/all', {
  headers: { Authorization: `Bearer ${token}` },
  body: { jsonrpc: '2.0', id: 1, method, params }
});

beforeEach(async () => {
  hooks = [];
  hookSecret = newWebhookSecret();
  rejectChallenge = false;
  const cimdDocs = {
    [CHATGPT]: { client_id: CHATGPT, client_name: 'ChatGPT', redirect_uris: [CHATGPT_CB], token_endpoint_auth_method: 'none' },
    [CLAUDE]: { client_id: CLAUDE, client_name: 'Claude', redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: 'none' }
  };
  env = await testEnv({
    CIMD_FETCH: async url => cimdDocs[url] ? Response.json(cimdDocs[url]) : new Response('no', { status: 404 }),
    MCP_EVENTS_FETCH: async (url, init) => {
      const body = String(init.body || '');
      hooks.push({ url, headers: init.headers, body });
      if (rejectChallenge) return Response.json({ challenge: 'wrong' });
      const parsed = JSON.parse(body);
      if (parsed.type === 'mcp.subscription.challenge') return Response.json({ challenge: parsed.challenge });
      return new Response('ok', { status: 200 });
    }
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

describe('MCP Events URL validation (OA4)', () => {
  it('blocks private, loopback, IPv6, non-https, non-default port and non-OpenAI hosts for ChatGPT', () => {
    const prod = { ENVIRONMENT: 'production' };
    expect(cleanEventCallbackUrl('https://hooks.example.com/mcp', { env: prod })).toBe('https://hooks.example.com/mcp');
    expect(cleanEventCallbackUrl('https://events.openai.com/mcp/cb', { env: prod, clientId: CHATGPT })).toBe('https://events.openai.com/mcp/cb');
    expect(cleanEventCallbackUrl('https://chatgpt.com/backend-api/events', { env: prod, clientId: CHATGPT })).toBe('https://chatgpt.com/backend-api/events');
    for (const bad of [
      'http://hooks.example.com/mcp',
      'https://hooks.example.com:8443/mcp',
      'https://localhost/mcp',
      'https://127.0.0.1/mcp',
      'https://10.0.0.1/mcp',
      'https://172.16.5.1/mcp',
      'https://192.168.1.1/mcp',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/mcp',
      'https://[::1]/mcp',
      'https://internal/mcp',
      'https://svc.local/mcp',
      'https://user:pass@hooks.example.com/mcp',
      'https://hooks.example.com/mcp#frag'
    ]) {
      expect(() => cleanEventCallbackUrl(bad, { env: prod }), bad).toThrow();
    }
    expect(() => cleanEventCallbackUrl('https://evil.example.com/mcp', { env: prod, clientId: CHATGPT })).toThrow(/openai\.com/);
    expect(cleanEventCallbackUrl('http://127.0.0.1:9000/events', { env: { ENVIRONMENT: 'local' }, clientId: CHATGPT })).toBe('http://127.0.0.1:9000/events');
  });
});

describe('MCP Events on /mcp/all (OA4)', () => {
  it('advertises events in initialize/server/discover, verifies Standard Webhooks challenge, refreshes, unsubscribes and seals secrets', async () => {
    const token = await connectGateway(CHATGPT, CHATGPT_CB, 'cronly:read hashbin:uploads:read');

    const init = await mcp(token, 'initialize');
    expect(init.status).toBe(200);
    expect(init.body.result.capabilities.events).toEqual({ subscribe: true, refresh: true });

    const disc = await mcp(token, 'server/discover');
    expect(disc.status).toBe(200);
    const types = disc.body.result.events.map(e => e.type);
    expect(types).toContain('cronly.run.failed');
    expect(types).toContain('hashbin.content.published');
    expect(types).not.toContain('hashbin.alias.expiring');
    expect(types).not.toContain('subetha.endpoint.failed');
    expect(disc.body.result.events.every(e => e.untrustedData === true)).toBe(true);

    // Subscribe with a client-supplied secret and verify the Standard Webhooks challenge signature.
    const m = meter(env);
    const sub = await mcp(token, 'events/subscribe', {
      url: 'https://events.openai.com/mcp/callback',
      events: ['cronly.run.failed', 'hashbin.content.published'],
      secret: hookSecret,
      filter: { job_id: 'job_123' },
      ttl_seconds: 3600
    });
    expect(sub.status).toBe(200);
    expect(sub.body.result.subscriptionId).toMatch(/^msub_/);
    expect(sub.body.result.secret).toBeUndefined();
    expect(hooks).toHaveLength(1);
    expect(hooks[0].headers['X-MCP-Subscription-Id']).toBe(sub.body.result.subscriptionId);
    const verified = await verifyStandardWebhook(hooks[0].headers, hooks[0].body, hookSecret);
    expect(verified.ok).toBe(true);
    // Costs stay inside trust_change worst case.
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.trust_change.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.trust_change.rowWrites);

    // Secret is sealed in storage, never returned by events/list, and opens with account+sub AAD.
    const accountDo = env.ACCOUNTS.objects.get('alice');
    const stored = await accountDo.storage.get(`mcpsub:${sub.body.result.subscriptionId}`);
    expect(stored.secret).toMatchObject({ kid: 'test-sealing-1' });
    expect(JSON.stringify(stored)).not.toContain(hookSecret);
    const opened = new TextDecoder().decode(await unseal(env, { account: 'alice', gateId: `mcpsub:${sub.body.result.subscriptionId}` }, stored.secret));
    expect(opened).toBe(hookSecret);

    const listed = await mcp(token, 'events/list');
    expect(listed.body.result.subscriptions).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(hookSecret);

    // Refresh extends expiry and fits renew bounds.
    const mRefresh = meter(env);
    const refreshed = await mcp(token, 'events/refresh', { subscriptionId: sub.body.result.subscriptionId, ttl_seconds: 7200 });
    expect(refreshed.status).toBe(200);
    expect(Date.parse(refreshed.body.result.expiresAt)).toBeGreaterThan(Date.parse(sub.body.result.expiresAt));
    expect(mRefresh.read().doRequests).toBeLessThanOrEqual(OPERATIONS.renew.doRequests);
    expect(mRefresh.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.renew.rowWrites);

    // Unsubscribe removes it cleanly (free).
    const unsub = await mcp(token, 'events/unsubscribe', { subscriptionId: sub.body.result.subscriptionId });
    expect(unsub.status).toBe(200);
    expect(unsub.body.result.unsubscribed).toBe(true);
    expect((await mcp(token, 'events/list')).body.result.subscriptions).toEqual([]);
  });

  it('refuses ungranted events with MCP step-up, rejects failed challenges without storing, and cancels on revocation', async () => {
    const token = await connectGateway(CLAUDE, CLAUDE_CB, 'cronly:read');

    // Ungranted event triggers 403 MCP step-up challenge without charging.
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const stepUp = await mcp(token, 'events/subscribe', { url: 'https://hooks.example.com/mcp', events: ['hashbin.alias.expiring'] });
    expect(stepUp.status).toBe(403);
    expect(stepUp.headers.get('WWW-Authenticate')).toContain('insufficient_scope');
    expect(stepUp.headers.get('WWW-Authenticate')).toContain('hashbin:aliases:read');
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);

    // Failed challenge echo does not store the subscription.
    rejectChallenge = true;
    const failed = await mcp(token, 'events/subscribe', { url: 'https://hooks.example.com/mcp', events: ['cronly.run.failed'] });
    expect(failed.body.error.data.code).toBe('challenge_failed');
    expect((await mcp(token, 'events/list')).body.result.subscriptions).toEqual([]);

    // Generated secret is returned once; revoking the connector cancels its subscriptions.
    rejectChallenge = false;
    const created = await mcp(token, 'events/subscribe', { url: 'https://hooks.example.com/mcp', events: ['cronly.run.failed'] });
    expect(created.body.result.secret).toMatch(/^whsec_/);
    const subId = created.body.result.subscriptionId;

    const creds = await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' });
    const connectorCid = creds.body.items.find(c => c.device?.kind === 'connector').cid;
    await call(env, 'DELETE', `/api/v1/credentials/${connectorCid}`, { auth: 'alice' });
    const accountDo = env.ACCOUNTS.objects.get('alice');
    expect(await accountDo.storage.get(`mcpsub:${subId}`)).toBeUndefined();
  });

  it('prunes expired subscriptions on alarm and bounds delivered event payloads to 256 KiB', async () => {
    const token = await connectGateway(CLAUDE, CLAUDE_CB, 'cronly:read');
    const created = await mcp(token, 'events/subscribe', { url: 'https://hooks.example.com/mcp', events: ['cronly.run.failed'], ttl_seconds: 300 });
    const subId = created.body.result.subscriptionId;
    const secret = created.body.result.secret;

    // Deliver one normal event and one oversize (> 256 KiB) event.
    hooks.length = 0;
    const ok = await deliverMcpEvent(env, { id: subId, url: 'https://hooks.example.com/mcp' }, secret, {
      type: 'cronly.run.failed', site: 'cronly.org', event: 'run.failed',
      summary: { job_id: 'job_1', status: 'failed' }, ref: { tool: 'cronly_list_runs', args: { job_id: 'job_1' } }
    });
    expect(ok).toMatchObject({ ok: true, status: 200, truncated: false });
    expect(hooks[0].headers['X-MCP-Subscription-Id']).toBe(subId);
    expect((await verifyStandardWebhook(hooks[0].headers, hooks[0].body, secret)).ok).toBe(true);
    expect(JSON.parse(hooks[0].body).untrusted_data).toBe(true);

    const big = await deliverMcpEvent(env, { id: subId, url: 'https://hooks.example.com/mcp' }, secret, {
      type: 'cronly.run.failed', site: 'cronly.org', event: 'run.failed',
      summary: { blob: 'a'.repeat(MCP_EVENT_MAX_BYTES + 1024) }, ref: { tool: 'cronly_list_runs', args: { job_id: 'job_1' } }
    });
    expect(big).toMatchObject({ ok: true, status: 200, truncated: true });
    expect(Buffer.byteLength(hooks[1].body)).toBeLessThanOrEqual(MCP_EVENT_MAX_BYTES);
    expect(JSON.parse(hooks[1].body)).toMatchObject({ truncated: true, untrusted_data: true, ref: { tool: 'cronly_list_runs' } });

    // Expire and run alarm: subscription row is pruned.
    const accountDo = env.ACCOUNTS.objects.get('alice');
    const row = await accountDo.storage.get(`mcpsub:${subId}`);
    await accountDo.storage.put(`mcpsub:${subId}`, { ...row, expires_at: Date.now() - 1000 });
    accountDo.storage.alarm = Date.now() - 1;
    await runAlarms(env);
    expect(await accountDo.storage.get(`mcpsub:${subId}`)).toBeUndefined();
  });
});
