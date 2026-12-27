import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter, runAlarms, ORIGIN } from '../test-utils/env.js';
import { generateKeyPair } from '../packages/verify/src/index.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { fakeAnthropicLinked } from '../test-utils/fakes/anthropic-linked.js';
import { forgetOperatorTokens } from './services/broker-operator.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { LINKED_BILLING_BETA, LINKED_BILLING_CHECK_INTERVAL_MS } from './services/claude-linked-billing.js';

// task B17 VX10, B13 AN7: Anthropic Linked billing (flag anthropic_linked_billing).

const CLIENT_ID = 'clapp_dba_linked_test';
const MESSAGE = { model: 'claude-sonnet-5-5', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] };
let workloadKeys;
let env; let sts; let linkedFake;
const realNow = Date.now; let t;

beforeEach(async () => {
  forgetOperatorTokens();
  t = Date.UTC(2026, 11, 4, 12, 0, 0);
  Date.now = () => t;
  if (!workloadKeys) {
    const pair = await generateKeyPair(true);
    workloadKeys = JSON.stringify([{ kid: 'wl-1', alg: 'ES256', jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) }]);
  }
  env = await testEnv({
    ANTHROPIC_OAUTH_CLIENT_ID: CLIENT_ID,
    WORKLOAD_KEYS: workloadKeys,
    DBA_OPERATOR_PAYERS: JSON.stringify({ anthropic: { organization_id: 'org_dba_operator', federation_rule_id: 'fdrl_operator' } }),
    PROVIDER_FLAGS: JSON.stringify({ anthropic_linked_billing: true, anthropic_wif: true })
  });
  const dba = { issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body };
  sts = fakeSts(dba);
  sts.rules.push({ provider: 'anthropic', exact: 'dba:operator:anthropic' });
  linkedFake = fakeAnthropicLinked({ ...dba, clientId: CLIENT_ID });
  env.PROVIDER_FETCH = async (url, init) => {
    const handled = await linkedFake.fetcher(url, init);
    if (handled) return handled;
    return sts.fetcher(url, init);
  };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

afterEach(() => { Date.now = realNow; });

async function connectLinked(who = 'alice', orgId = 'org_claude_acme') {
  const started = await call(env, 'POST', '/api/v1/claude/linked-billing/start', { auth: who, body: {} });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const reqUri = new URL(started.body.authorize_url).searchParams.get('request_uri');
  const approved = linkedFake.approvePar(reqUri, { organization_id: orgId });
  const finished = await call(env, 'POST', '/api/v1/claude/linked-billing/finish', { auth: who, body: approved });
  expect(finished.status, JSON.stringify(finished.body)).toBe(200);
  return { started: started.body, finished: finished.body };
}

async function callAs(device, cred, body, headers = {}) {
  for (let nonce = null, i = 0; ; i++) {
    const res = await call(env, 'POST', '/api/v1/claude/messages', {
      headers: { ...(await device.headers('POST', '/api/v1/claude/messages', cred, nonce)), ...headers },
      body
    });
    nonce = res.headers.get('DPoP-Nonce');
    if (!(res.status === 401 && nonce && i < 3)) return res;
  }
}

describe('Anthropic Linked billing (VX10 / AN7)', () => {
  it('links via WIF-authenticated PAR + PKCE, checks iss, seals refresh token, and links the Claude org identity (AN10)', async () => {
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const { finished } = await connectLinked('alice', 'org_acme_123');
    expect(finished).toMatchObject({
      enabled: true, configured: true, connected: true, status: 'live',
      organization_id: 'org_acme_123', identity_linked: true,
      cost_microdollars: price('trust_change')
    });
    expect(finished.user_profile_id).toMatch(/^uprof_/);
    expect(finished.connection_id).toMatch(/^ocon_/);
    expect(finished.refresh_token).toBeUndefined();
    expect(finished.sealed_refresh_token).toBeUndefined();

    // Refresh token is sealed in storage, never stored in plaintext.
    const stored = await env.ACCOUNTS.objects.get('alice').storage.get('clink');
    expect(stored.sealed_refresh_token).toMatchObject({ kid: 'test-sealing-1' });
    expect(JSON.stringify(stored)).not.toContain('clrt_');

    // Claude org identity linked as side effect (AN10).
    const ids = (await call(env, 'GET', '/api/v1/identities', { auth: 'alice' })).body.items;
    expect(ids).toContainEqual(expect.objectContaining({ provider: 'anthropic', subject: 'org_acme_123' }));

    // Balance charged trust_change.
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - price('trust_change'));

    // Wrong RFC 9207 iss is refused before taking state.
    const started = await call(env, 'POST', '/api/v1/claude/linked-billing/start', { auth: 'alice', body: {} });
    const reqUri = new URL(started.body.authorize_url).searchParams.get('request_uri');
    const approved = linkedFake.approvePar(reqUri);
    const badIss = await call(env, 'POST', '/api/v1/claude/linked-billing/finish', { auth: 'alice', body: { ...approved, iss: 'https://evil.example' } });
    expect(badIss).toMatchObject({ status: 400, body: { code: 'invalid_issuer' } });
  });

  it('forwards Claude Messages calls with user-profile billing headers, streams, enforces caps, and refuses code_execution', async () => {
    const { finished } = await connectLinked();
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const m = meter(env);
    const res = await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { ...MESSAGE, payer: 'linked' } });
    expect(res.status).toBe(200);
    expect(res.body.content[0].text).toBe('linked ok');
    expect(res.headers.get('DBA-Payer')).toBe('linked');
    expect(res.headers.get('DBA-Linked-Billing')).toBe(finished.connection_id);
    expect(res.headers.get('DBA-Cost-Microdollars')).toBe(String(price('broker_fee')));
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);

    // Verify outbound Anthropic request carried exact Linked billing headers and billing_policy.
    const msgCall = linkedFake.calls.find(c => c.url === 'https://api.anthropic.com/v1/messages');
    expect(msgCall.headers['anthropic-user-profile-id']).toBe(finished.user_profile_id);
    expect(msgCall.headers['anthropic-beta']).toBe(LINKED_BILLING_BETA);
    expect(JSON.parse(msgCall.body).billing_policy).toEqual({ bill_to: 'user_profile' });

    // Streaming passes through.
    const streamed = await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { ...MESSAGE, payer: 'linked', stream: true } });
    expect(streamed.status).toBe(200);
    expect(streamed.headers.get('Content-Type')).toContain('text/event-stream');
    expect(streamed.body).toContain('msg_lb_stream');

    // Monthly spend tracked on status endpoint.
    const status = (await call(env, 'GET', '/api/v1/claude/linked-billing', { auth: 'alice' })).body;
    expect(status.spend_month).toMatchObject({ calls: 2, microdollars: 2 * price('broker_fee') });
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - 2 * price('broker_fee'));

    // Billable code_execution is refused for Linked billing (AN7 §11.1).
    const codeExec = await call(env, 'POST', '/api/v1/claude/messages', {
      auth: 'alice',
      headers: { 'DBA-Allow-Server-Tools': 'code_execution' },
      body: { ...MESSAGE, payer: 'linked', tools: [{ type: 'code_execution_20250522', name: 'code_execution' }] }
    });
    expect(codeExec).toMatchObject({ status: 400, body: { code: 'tool_not_allowed_linked_billing' } });

    // Non-Claude family refuses payer: linked.
    const openai = await call(env, 'POST', '/api/v1/openai/responses', { auth: 'alice', body: { model: 'gpt-6-luna', max_output_tokens: 32, input: 'hi', payer: 'linked' } });
    expect(openai).toMatchObject({ status: 400, body: { code: 'invalid_payer' } });
  });

  it('honours require_zdr: refuses Linked billing and falls through limits.payers to a WIF link', async () => {
    await connectLinked();
    // Create a live Anthropic WIF link for fallback.
    const createdLink = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'anthropic', name: 'Own org', target: { organization_id: 'org_own', federation_rule_id: 'fdrl_own1' } } })).body;
    sts.rules.push({ provider: 'anthropic', exact: createdLink.setup.subject });
    const prevFetch = env.PROVIDER_FETCH;
    env.PROVIDER_FETCH = async (url, init) => {
      if (String(url) === 'https://api.anthropic.com/v1/models?limit=1') return Response.json({ data: [{ id: 'claude-sonnet-5-5' }] });
      if (String(url) === 'https://api.anthropic.com/v1/messages' && !init.headers['anthropic-user-profile-id']) {
        return Response.json({ id: 'msg_link_1', content: [{ type: 'text', text: 'wif link ok' }] });
      }
      return prevFetch(url, init);
    };
    expect((await call(env, 'POST', `/api/v1/links/${createdLink.id}/verify`, { auth: 'alice' })).body.status).toBe('live');

    // Turn on require_zdr (allowed without recent sign-in since it tightens a guard).
    const set = await call(env, 'PATCH', '/api/v1/account/settings', { auth: 'alice', body: { require_zdr: true } });
    expect(set.status).toBe(200);
    expect(set.body.require_zdr).toBe(true);

    // Explicit payer: linked is refused 409 zdr_requires_link.
    const explicit = await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { ...MESSAGE, payer: 'linked' } });
    expect(explicit).toMatchObject({ status: 409, body: { code: 'zdr_requires_link' } });

    // Device grant with limits.payers: ['linked', 'link'] falls through to the user's own WIF link!
    const device = await newDevice();
    const cred = (await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { payers: ['linked', 'link'] } }]
    })).approve.body.credential;
    const fellBack = await callAs(device, cred, MESSAGE);
    expect(fellBack.status).toBe(200);
    expect(fellBack.headers.get('DBA-Payer')).toBe('link');
    expect(fellBack.headers.get('DBA-Link')).toBe(createdLink.id);
    expect(fellBack.body.content[0].text).toBe('wif link ok');
  });

  it('marks needs_attention on billing errors, re-checks before the next call, runs daily alarm checks, and revokes on disconnect', async () => {
    const { finished } = await connectLinked();

    // 402 spend limit transitions to needs_attention.
    linkedFake.failNextMessage(402, { error: { type: 'billing_limit_exceeded', message: 'Monthly org spend cap reached' } });
    const limited = await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { ...MESSAGE, payer: 'linked' } });
    expect(limited.status).toBe(402);
    expect(limited.headers.get('DBA-Payer')).toBe('linked');
    expect((await call(env, 'GET', '/api/v1/claude/linked-billing', { auth: 'alice' })).body).toMatchObject({ status: 'needs_attention' });

    // Next call re-checks health first; since the connection is active again, it recovers and succeeds!
    const recovered = await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { ...MESSAGE, payer: 'linked' } });
    expect(recovered.status).toBe(200);
    expect((await call(env, 'GET', '/api/v1/claude/linked-billing', { auth: 'alice' })).body.status).toBe('live');

    // Revoke connection on Anthropic's side; daily alarm detects it and marks needs_attention.
    linkedFake.setConnectionStatus(finished.connection_id, 'revoked');
    t += LINKED_BILLING_CHECK_INTERVAL_MS + 1000;
    await runAlarms(env);
    expect((await call(env, 'GET', '/api/v1/claude/linked-billing', { auth: 'alice' })).body).toMatchObject({ status: 'needs_attention' });

    // Subsequent broker call re-checks, sees revoked, refuses 402 no_payer without charging broker_fee.
    const beforeRefuse = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const refused = await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { ...MESSAGE, payer: 'linked' } });
    expect(refused).toMatchObject({ status: 402, body: { code: 'no_payer' } });
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(beforeRefuse);

    // Disconnect revokes the refresh token at Anthropic and deletes the record.
    const del = await call(env, 'DELETE', '/api/v1/claude/linked-billing', { auth: 'alice' });
    expect(del).toMatchObject({ status: 200, body: { deleted: true, connection_id: finished.connection_id } });
    expect(linkedFake.revokedTokens).toHaveLength(1);
    expect((await call(env, 'GET', '/api/v1/claude/linked-billing', { auth: 'alice' })).body.connected).toBe(false);
  });

  it('is off behind anthropic_linked_billing and refuses agent browsers on mutations', async () => {
    const agent = { 'Signature-Agent': '"https://chatgpt.com"', 'Signature-Input': 'sig1=("@authority");tag="web-bot-auth"' };
    expect((await call(env, 'POST', '/api/v1/claude/linked-billing/start', { auth: 'alice', headers: agent, body: {} })).body.code).toBe('agent_not_allowed');
    expect((await call(env, 'DELETE', '/api/v1/claude/linked-billing', { auth: 'alice', headers: agent })).body.code).toBe('agent_not_allowed');

    env.PROVIDER_FLAGS = JSON.stringify({ anthropic_linked_billing: false });
    expect((await call(env, 'GET', '/api/v1/claude/linked-billing', { auth: 'alice' })).body.enabled).toBe(false);
    expect((await call(env, 'POST', '/api/v1/claude/linked-billing/start', { auth: 'alice', body: {} })).body.code).toBe('feature_disabled');
    expect((await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { ...MESSAGE, payer: 'linked' } })).body.code).toBe('payer_not_available');
  });
});
