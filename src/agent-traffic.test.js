import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { API_ROUTES } from './index.js';
import { SENSITIVE_ROUTES, AGENT_DEPOSIT_CAP_CENTS, agentOf } from './services/agent-traffic.js';

// Agent traffic (STATUS B17 VX13, OA §13.3): agent browsers keep the session's reads and ordinary
// actions, never the sensitive ones; deposits they start are capped per day and announced.

const CHATGPT = { 'Signature-Agent': '"https://chatgpt.com"', 'Signature-Input': 'sig1=("@authority" "signature-agent");created=1;expires=2;keyid="k";tag="web-bot-auth"', Signature: 'sig1=:AAAA:' };

function fakeStripe() {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push(new URLSearchParams(init.body));
    const id = `cs_test_${requests.length}`;
    return new Response(JSON.stringify({ id, object: 'checkout.session', url: `https://checkout.stripe.com/c/pay/${id}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { requests, fetch };
}

let env;
beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

describe('agent traffic', () => {
  it('lists only declared routes', () => {
    const declared = new Set(API_ROUTES.map(r => `${r.method} ${r.path}`));
    expect([...SENSITIVE_ROUTES].filter(r => !declared.has(r))).toEqual([]);
  });

  it('recognises Web Bot Auth headers and Cloudflare verified bots, naming only known agents', () => {
    const req = (headers, cf) => Object.assign(new Request('https://devicebasedauth.org/', { headers }), { cf });
    expect(agentOf(req({}))).toBeNull();
    expect(agentOf(req(CHATGPT))).toEqual({ agent: 'https://chatgpt.com', name: 'ChatGPT agent' });
    expect(agentOf(req({ 'Signature-Agent': 'g="https://agent.bot.goog"' }))).toEqual({ agent: 'https://agent.bot.goog', name: 'Google agent' });
    expect(agentOf(req({ 'Signature-Input': 'x=("@authority");tag="web-bot-auth"' }))).toEqual({ agent: null, name: 'an agent browser' });
    expect(agentOf(req({ 'Signature-Agent': '"https://evil.example"' }))).toEqual({ agent: null, name: 'an agent browser' });
    expect(agentOf(req({}, { verifiedBotCategory: 'AI Assistant' }))).toEqual({ agent: null, name: 'an agent browser' });
    expect(agentOf(req({ 'Signature-Input': 'sig1=("@authority");tag="site"' }))).toBeNull();
  });

  it('refuses sensitive actions to an agent browser, signed or not, and keeps the rest', async () => {
    const asAgent = { auth: 'alice', headers: CHATGPT };
    const refused = await call(env, 'POST', '/api/v1/keys', { ...asAgent, body: { name: 'agent', scopes: ['account:read'] } });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'agent_not_allowed', agent: 'https://chatgpt.com' });
    expect(refused.body.error).toMatch(/yourself on your own device/);
    expect((await call(env, 'POST', '/api/v1/agent-keys', { ...asAgent, body: { name: 'x', actions: ['hashbin:read'], days: 30 } })).body.code).toBe('agent_not_allowed');
    expect((await call(env, 'POST', '/api/v1/recover', { headers: CHATGPT, body: {} })).body.code).toBe('agent_not_allowed');
    expect((await call(env, 'PATCH', '/api/v1/account/settings', { ...asAgent, body: {} })).body.code).toBe('agent_not_allowed');
    // Reads and non-sensitive actions still work for the agent.
    expect((await call(env, 'GET', '/api/v1/account', asAgent)).status).toBe(200);
    expect((await call(env, 'GET', '/api/v1/keys', asAgent)).status).toBe(200);
    // The same request from the person's own browser works.
    expect((await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'mine', scopes: ['account:read'] } })).status).toBe(200);
  });

  it('caps the deposits an agent starts per day and records them', async () => {
    const stripe = fakeStripe();
    Object.assign(env, { STRIPE_SECRET_KEY: 'sk_test_dba', STRIPE_FETCH: stripe.fetch });
    const deposit = (credit, headers = CHATGPT) => call(env, 'POST', '/api/v1/payments/checkout', { auth: 'alice', headers, body: { credit_cents: credit } });
    const first = await deposit(2000);
    expect(first.body).toMatchObject({ url: expect.any(String) });
    expect(stripe.requests[0].get('metadata[agent]')).toBe('https://chatgpt.com');
    expect((await deposit(2000)).status).toBe(200);
    expect((await deposit(1000)).status).toBe(200);
    const over = await deposit(500);
    expect(over.status).toBe(403);
    expect(over.body).toMatchObject({ code: 'agent_deposit_cap', used_cents: AGENT_DEPOSIT_CAP_CENTS, cap_cents: AGENT_DEPOSIT_CAP_CENTS });
    expect(stripe.requests).toHaveLength(3);
    // The person's own deposits are not capped by this rule.
    expect((await deposit(2000, {})).status).toBe(200);
    expect(stripe.requests[3].get('metadata[agent]')).toBeNull();
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items;
    expect(audit.filter(a => a.type === 'deposit.agent_started').map(a => a.credit_cents).sort()).toEqual([1000, 2000, 2000]);
    expect(audit.filter(a => a.type === 'deposit.agent_started').every(a => a.via === 'ChatGPT agent')).toBe(true);
  });

  it('records the agent on the audit rows of what it may do, and nothing for the person', async () => {
    const created = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'old', scopes: ['account:read'] } })).body;
    const id = created.id ?? created.key_id;
    expect((await call(env, 'DELETE', `/api/v1/keys/${id}`, { auth: 'alice', headers: { 'Signature-Agent': 'g="https://agent.bot.goog"' } })).status).toBe(200);
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items;
    expect(audit.find(a => a.type === 'key.revoked')).toMatchObject({ key_id: id, via: 'Google agent' });
    expect(audit.find(a => a.type === 'key.created')).not.toHaveProperty('via');
  });
});
