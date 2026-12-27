import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { ORIGIN } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { cleanSessionRequest } from './api/broker-sessions.js';

// task B17 VX10 sessions adapter: Claude Managed Agents sessions through an Anthropic link,
// against the fake STS (VX14) and a fake Sessions API.

let env; let sts; let calls; let sessions;
beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"anthropic_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  calls = []; sessions = new Map();
  const api = async (url, init) => {
    const u = new URL(String(url));
    if (u.host !== 'api.anthropic.com' || !u.pathname.startsWith('/v1/sessions')) return null;
    calls.push({ url: u.href, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    if (init.method === 'POST' && u.pathname === '/v1/sessions') {
      const id = `sesn_${sessions.size + 1}abc`;
      sessions.set(id, { type: 'session', id, status: 'running' });
      return Response.json(sessions.get(id));
    }
    const [, , , id, rest] = u.pathname.split('/');
    if (!sessions.has(id)) return Response.json({ type: 'error', error: { type: 'not_found_error', message: 'no session' } }, { status: 404 });
    if (rest === 'events') return Response.json({ data: [{ type: 'agent.message', content: [{ type: 'text', text: 'done' }] }, { type: 'session.status_idle', stop_reason: { type: 'end_turn' } }], next_page: null });
    return Response.json({ ...sessions.get(id), status: 'idle' });
  };
  env.PROVIDER_FETCH = combineFetchers(api, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function liveLink(operations) {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'anthropic', name: 'Agents', target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_test1234' }, ...(operations ? { operations } : {}) } })).body;
  sts.rules.push({ provider: 'anthropic', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link;
}
const start = { agent: 'agent_abc123', environment_id: 'env_abc123', title: 'Nightly', initial_events: [{ type: 'user.message', content: [{ type: 'text', text: 'Go' }] }], budget: { type: 'limit', max_list_cost: { amount: '500', currency: 'USD' } } };
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

describe('Managed Agents sessions through the broker (VX10)', () => {
  it('starts a session through the Anthropic link, then reads it and its events, a broker fee each', async () => {
    const link = await liveLink();
    const before = await balance();
    const m = meter(env);
    const created = await call(env, 'POST', '/api/v1/claude/sessions', { auth: 'alice', body: start });
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body).toMatchObject({ id: 'sesn_1abc', status: 'running' });
    expect(created.headers.get('DBA-Link')).toBe(link.id);
    expect(calls[0]).toMatchObject({ url: 'https://api.anthropic.com/v1/sessions', method: 'POST', body: start });
    expect(calls[0].headers['anthropic-beta']).toBe('managed-agents-2026-04-01');
    expect(calls[0].headers.Authorization).toMatch(/^Bearer anthropic-token-/);
    expect((await call(env, 'GET', '/api/v1/claude/sessions/sesn_1abc', { auth: 'alice' })).body.status).toBe('idle');
    const events = await call(env, 'GET', '/api/v1/claude/sessions/sesn_1abc/events?limit=100', { auth: 'alice' });
    expect(events.body.data.at(-1).stop_reason.type).toBe('end_turn');
    expect(calls[2].url).toBe('https://api.anthropic.com/v1/sessions/sesn_1abc/events?limit=100');
    expect(await balance()).toBe(before - 3 * price('broker_fee'));
    // Only sessions this account started; only limit and page are forwarded.
    expect((await call(env, 'GET', '/api/v1/claude/sessions/sesn_9zzz', { auth: 'alice' })).body.code).toBe('response_not_found');
    expect((await call(env, 'GET', '/api/v1/claude/sessions/sesn_1abc/events?order=desc', { auth: 'alice' })).body.code).toBe('invalid_request');
    expect(await balance()).toBe(before - 3 * price('broker_fee'));
  });

  it('needs a grant naming the agent; caps a credential\'s fees', async () => {
    await liveLink();
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude-agents/agent_abc123'], limits: { spend_usd_per_month: price('broker_fee') / 1e6 } }] })).approve.body.credential;
    const asDevice = async (method, path, body, who = device, cred = credential) => {
      for (let nonce = null, i = 0; ; i++) {
        const answer = await call(env, method, path, { headers: await who.headers(method, path, cred, nonce), body });
        nonce = answer.headers.get('DPoP-Nonce');
        if (!(answer.status === 401 && nonce && i < 3)) return answer;
      }
    };
    expect(await asDevice('POST', '/api/v1/claude/sessions', { ...start, agent: 'agent_other1' })).toMatchObject({ status: 403, body: { code: 'model_not_granted' } });
    expect((await asDevice('POST', '/api/v1/claude/sessions', start)).status).toBe(200);
    expect(await asDevice('GET', '/api/v1/claude/sessions/sesn_1abc')).toMatchObject({ status: 402, body: { code: 'credential_budget_reached' } });
    // A model grant does not reach agents.
    const modelOnly = await newDevice();
    const other = (await enroll(env, 'alice', modelOnly, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'] }] })).approve.body.credential;
    expect(await asDevice('POST', '/api/v1/claude/sessions', start, modelOnly, other)).toMatchObject({ status: 403, body: { code: 'model_not_granted' } });
    // A credential pinned to another link cannot start or read the session.
    const wrongLink = await newDevice();
    const pinned = (await enroll(env, 'alice', wrongLink, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude-agents/*'], limits: { links: ['lnk_0000000000000000'] } }] })).approve.body.credential;
    expect(await asDevice('GET', '/api/v1/claude/sessions/sesn_1abc', undefined, wrongLink, pinned)).toMatchObject({ status: 403, body: { code: 'link_not_granted' } });
  });

  it('only an Anthropic link with the agents operation serves sessions', async () => {
    await liveLink(['messages']);
    expect((await call(env, 'POST', '/api/v1/claude/sessions', { auth: 'alice', body: start })).body.code).toBe('no_payer');
    expect(calls).toHaveLength(0);
  });

  it('refuses overrides, vaults, resources and unknown members before any charge', () => {
    expect(cleanSessionRequest(start)).toMatchObject({ agentId: 'agent_abc123' });
    expect(cleanSessionRequest({ ...start, agent: { type: 'agent', id: 'agent_abc123', version: 3 } }).agentId).toBe('agent_abc123');
    expect(() => cleanSessionRequest({ ...start, agent: { type: 'agent_with_overrides', id: 'agent_abc123', tools: [] } })).toThrow(/overrides/);
    expect(() => cleanSessionRequest({ ...start, vault_ids: ['vlt_1'] })).toThrow(/vault_ids/);
    expect(() => cleanSessionRequest({ ...start, resources: [] })).toThrow(/resources/);
    expect(() => cleanSessionRequest({ ...start, initial_events: [{ type: 'user.interrupt' }] })).toThrow(/initial_events/);
    expect(() => cleanSessionRequest({ ...start, budget: { type: 'limit', max_list_cost: { amount: '5.00', currency: 'USD' } } })).toThrow(/budget/);
    expect(() => cleanSessionRequest({ ...start, environment_id: undefined })).toThrow(/environment_id/);
    expect(() => cleanSessionRequest({ ...start, extra: 1 })).toThrow(/Unknown/);
  });
});
