import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { ORIGIN } from '../test-utils/env.js';
import { price, passesFloor } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { chooseLink, cleanBrokerRequest } from './services/broker.js';
import { requireModelGrant } from './api/broker.js';

// task B17 VX10: the model broker's core with the link payer, against the fake STS (VX14) and a
// fake Anthropic Messages endpoint.

let env; let sts; let vendorCalls; let vendorAnswer;
beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"anthropic_wif":true,"openai_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  vendorCalls = [];
  vendorAnswer = body => Response.json({ id: 'msg_1', type: 'message', model: body.model, content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 3, output_tokens: 1 } });
  const messages = async (url, init) => {
    const u = String(url);
    if (!['https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/responses'].includes(u) && !u.includes('/publishers/') && !u.includes('.azure.com/')) return null;
    const body = JSON.parse(init.body); vendorCalls.push({ url: String(url), headers: init.headers, body });
    return vendorAnswer(body);
  };
  env.PROVIDER_FETCH = combineFetchers(messages, sts.fetcher);
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});

async function liveLink(owner = 'alice', name = 'Claude') {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: owner, body: { provider: 'anthropic', name, target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_test1234' } } })).body;
  sts.rules.push({ provider: 'anthropic', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: owner })).body.status).toBe('live');
  return link;
}
const ask = (body, auth = 'alice', headers = {}) => call(env, 'POST', '/api/v1/claude/messages', { auth, body, headers });
const message = { model: 'claude-haiku-4-5', max_tokens: 100, messages: [{ role: 'user', content: 'Say hi' }] };
const balance = async who => (await call(env, 'GET', '/api/v1/account', { auth: who })).body.balance_microdollars;

describe('model broker (VX10)', () => {
  it('forwards a Messages call through the account\'s Anthropic link and charges only the broker fee', async () => {
    const link = await liveLink();
    const before = await balance('alice');
    const m = meter(env);
    const answer = await ask({ ...message, link: link.id }, 'alice', { 'anthropic-version': '2023-06-01' });
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    expect(answer.status).toBe(200);
    expect(answer.body.content[0].text).toBe('hi');
    expect(answer.headers.get('DBA-Payer')).toBe('link');
    expect(answer.headers.get('DBA-Link')).toBe(link.id);
    expect(Number(answer.headers.get('DBA-Cost-Microdollars'))).toBe(price('broker_fee'));
    expect(await balance('alice')).toBe(before - price('broker_fee'));
    expect(vendorCalls).toHaveLength(1);
    expect(vendorCalls[0].headers.Authorization).toMatch(/^Bearer anthropic-token-/);
    expect(vendorCalls[0].headers['anthropic-version']).toBe('2023-06-01');
    expect(vendorCalls[0].body).toEqual(message);
    // With one live link the link may be left out.
    expect((await ask(message)).status).toBe(200);
  });

  it('serves Claude on Vertex AI through a Google link that names its project and region', async () => {
    const vertex = { provider: 'google', name: 'Vertex', kinds: ['vertex'], target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', region: 'us-east5' } };
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: vertex })).body;
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
    const answer = await ask({ ...message, model: 'claude-haiku-4-5@20251001', stream: true });
    expect(answer.status).toBe(200);
    expect(answer.headers.get('DBA-Link')).toBe(link.id);
    expect(vendorCalls[0].url).toBe('https://us-east5-aiplatform.googleapis.com/v1/projects/my-project/locations/us-east5/publishers/anthropic/models/claude-haiku-4-5%4020251001:streamRawPredict');
    expect(vendorCalls[0].body).toEqual({ anthropic_version: 'vertex-2023-10-16', max_tokens: 100, messages: message.messages, stream: true });
    // The same link serves Gemini: model and stream move into the URL.
    const gemini = await call(env, 'POST', '/api/v1/gemini/generate', { auth: 'alice', body: { model: 'gemini-2.5-flash', stream: true, contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 100 } } });
    expect(gemini.status).toBe(200);
    expect(vendorCalls[1].url).toBe('https://us-east5-aiplatform.googleapis.com/v1/projects/my-project/locations/us-east5/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse');
    expect(vendorCalls[1].body).toEqual({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 100 } });
    expect((await call(env, 'POST', '/api/v1/gemini/generate', { auth: 'alice', body: { model: 'gemini-2.5-flash', contents: [] } })).body.error).toMatch(/generationConfig.maxOutputTokens/);
    // Without a project id and region the link cannot serve Claude.
    const bare = (await call(env, 'POST', '/api/v1/links', { auth: 'bob', body: { ...vertex, target: { ...vertex.target, project_id: undefined, region: undefined } } })).body;
    expect((await ask({ ...message, link: bare.id }, 'bob')).body.code).toBe('link_cannot_serve');
  });

  it('serves OpenAI\'s Responses API through an OpenAI link: never stored, one safety id per account', async () => {
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'openai', name: 'OpenAI', target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } } })).body;
    sts.rules.push({ provider: 'openai', exact: link.setup.subject });
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
    const respond = (body, auth = 'alice') => call(env, 'POST', '/api/v1/openai/responses', { auth, body });
    const input = { model: 'gpt-5-mini', max_output_tokens: 200, input: 'Say hi' };
    expect((await respond(input)).status).toBe(200);
    expect(vendorCalls[0].url).toBe('https://api.openai.com/v1/responses');
    expect(vendorCalls[0].headers.Authorization).toMatch(/^Bearer openai-token-/);
    expect(vendorCalls[0].body).toMatchObject({ ...input, store: false, safety_identifier: expect.stringMatching(/^dba_[0-9a-f]{32}$/) });
    expect(vendorCalls[0].body.safety_identifier).not.toContain('alice');
    await respond(input);
    expect(vendorCalls[1].body.safety_identifier).toBe(vendorCalls[0].body.safety_identifier);
    expect((await respond({ ...input, store: true })).body.code).toBe('store_not_allowed');
    expect((await respond({ ...input, previous_response_id: 'resp_1' })).body.code).toBe('tools_not_allowed');
    expect((await respond({ ...input, max_output_tokens: undefined })).body.error).toMatch(/max_output_tokens/);
    // A Claude call cannot use the OpenAI link.
    expect((await ask(message)).body.code).toBe('no_payer');
  });

  it('serves Claude and Azure OpenAI in Foundry through an Azure link naming its resource', async () => {
    const azure = { provider: 'microsoft', name: 'Foundry', kinds: ['foundry'], target: { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', foundry_resource: 'my-foundry' } };
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: azure })).body;
    expect(link.target.foundry_resource).toBe('my-foundry');
    sts.rules.push({ provider: 'microsoft', tenant: azure.target.tenant_id, client_id: azure.target.client_id, exact: link.setup.subject });
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
    expect((await ask({ ...message, model: 'my-claude-deployment' })).status).toBe(200);
    expect(vendorCalls[0].url).toBe('https://my-foundry.services.ai.azure.com/anthropic/v1/messages');
    expect(vendorCalls[0].headers['anthropic-version']).toBe('2023-06-01');
    expect((await call(env, 'POST', '/api/v1/openai/responses', { auth: 'alice', body: { model: 'my-gpt', max_output_tokens: 50, input: 'hi' } })).status).toBe(200);
    expect(vendorCalls[1].url).toBe('https://my-foundry.openai.azure.com/openai/v1/responses');
    expect(vendorCalls[1].body.store).toBe(false);
    expect((await call(env, 'POST', '/api/v1/links', { auth: 'bob', body: { ...azure, target: { ...azure.target, foundry_resource: 'Bad_Name' } } })).body.code).toBe('invalid_link');
  });

  it('streams the vendor\'s answer through', async () => {
    await liveLink();
    vendorAnswer = () => new Response('event: message_start\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    const answer = await ask({ ...message, stream: true });
    expect(answer.headers.get('Content-Type')).toBe('text/event-stream');
    expect(answer.body).toContain('event: message_start');
  });

  it('keeps both spend counters when token handouts and broker calls share a link', async () => {
    const link = await liveLink();
    for (let i = 0; i < 2; i++) {
      expect((await ask(message)).status).toBe(200);
      expect((await call(env, 'POST', `/api/v1/links/${link.id}/token`, { auth: 'alice', body: { operation: 'messages' } })).status).toBe(200);
    }
    const get = await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' });
    expect(get.body.spend_month).toMatchObject({ calls: 4, broker_fee: 2, link_token: 2, microdollars: 2 * (price('broker_fee') + price('link_token')) });
    const list = await call(env, 'GET', '/api/v1/links', { auth: 'alice' });
    expect(list.body.items[0].spend_month).toEqual(get.body.spend_month);
  });

  it('refuses before charging: no payer, tools, bad bodies, another account\'s link', async () => {
    const before = await balance('alice');
    expect(await ask(message)).toMatchObject({ status: 402, body: { code: 'no_payer', payers_tried: ['link'] } });
    expect((await ask({ ...message, mcp_servers: [{ url: 'https://evil.example/mcp' }] })).body).toMatchObject({ code: 'tools_not_allowed', members: ['mcp_servers'] });
    expect((await ask({ ...message, tools: [{ type: 'bash_20250124', name: 'bash' }] })).body).toMatchObject({ code: 'tools_not_allowed', tool_type: 'bash_20250124' });
    expect((await ask({ ...message, max_tokens: 1_000_000 })).body.code).toBe('invalid_max_tokens');
    expect((await ask({ ...message, model: 'Bad Model' })).body.code).toBe('invalid_model');
    const bobs = await liveLink('bob');
    expect((await ask({ ...message, link: bobs.id })).body.code).toBe('link_not_found');
    expect(await balance('alice')).toBe(before);
    await liveLink('alice', 'one'); await liveLink('alice', 'two');
    expect((await ask(message)).body.code).toBe('link_required');
  });

  it('a device may call only the models its grant names', async () => {
    await liveLink();
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/claude-haiku-*'] }] })).approve.body.credential;
    const asDevice = async body => {
      let answer = await call(env, 'POST', '/api/v1/claude/messages', { headers: await device.headers('POST', '/api/v1/claude/messages', credential), body });
      const nonce = answer.headers.get('DPoP-Nonce');
      if (answer.status === 401 && nonce) answer = await call(env, 'POST', '/api/v1/claude/messages', { headers: await device.headers('POST', '/api/v1/claude/messages', credential, nonce), body });
      return answer;
    };
    const first = await asDevice(message);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(await asDevice({ ...message, model: 'claude-opus-4-1' })).toMatchObject({ status: 403, body: { code: 'model_not_granted' } });
    const other = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'reader', scopes: ['credentials:read'] } })).body.secret;
    expect((await call(env, 'POST', '/api/v1/claude/messages', { auth: `ApiKey ${other}`, body: message })).body.code).toBe('insufficient_scope');
  });

  it("enforces a device grant's monthly spend limit on broker fees, also for concurrent calls (cronly job credentials)", async () => {
    await liveLink();
    const device = await newDevice();
    const limit = 2 * price('broker_fee') / 1e6;
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { spend_usd_per_month: limit } }] })).approve.body.credential;
    const asDevice = async () => {
      for (let nonce = null, i = 0; ; i++) {
        const answer = await call(env, 'POST', '/api/v1/claude/messages', { headers: await device.headers('POST', '/api/v1/claude/messages', credential, nonce), body: message });
        nonce = answer.headers.get('DPoP-Nonce');
        if (!(answer.status === 401 && nonce && i < 3)) return answer;
      }
    };
    const m = meter(env);
    expect((await asDevice()).status).toBe(200);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    const before = await balance('alice');
    const [a, b] = await Promise.all([asDevice(), asDevice()]);
    expect([a.status, b.status].sort()).toEqual([200, 402]);
    expect([a, b].find(r => r.status === 402).body).toMatchObject({ code: 'credential_budget_reached', limit_microdollars: 2 * price('broker_fee'), spent_microdollars: 2 * price('broker_fee') });
    expect(await balance('alice')).toBe(before - price('broker_fee'));
    expect(vendorCalls).toHaveLength(2);
    // The owner's own calls are not this credential's.
    expect((await ask(message)).status).toBe(200);
    // A new UTC month starts the credential over.
    const storage = env.ACCOUNTS.get('alice').storage;
    const cid = JSON.parse(atob(credential.split('.')[1].replaceAll('-', '+').replaceAll('_', '/'))).cid;
    const cred = await storage.get(`cred:${cid}`);
    await storage.put(`cred:${cid}`, { ...cred, broker_spend: { ...cred.broker_spend, month: '2000-01' } });
    expect((await asDevice()).status).toBe(200);
  });

  it.each([
    ['claude', '/api/v1/claude/messages', message, { ...message, max_tokens: 101 }],
    ['openai', '/api/v1/openai/responses', { model: 'gpt-5-mini', max_output_tokens: 100, input: 'hi' }, { model: 'gpt-5-mini', max_output_tokens: 101, input: 'hi' }],
    ['gemini', '/api/v1/gemini/generate', { model: 'gemini-2.5-flash', generationConfig: { maxOutputTokens: 100 }, contents: [] }, { model: 'gemini-2.5-flash', generationConfig: { maxOutputTokens: 101 }, contents: [] }]
  ])('enforces the %s output cap before charging, exchanging or forwarding', async (family, path, body, oversized) => {
    const config = {
      claude: { provider: 'anthropic', target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_test1234' } },
      openai: { provider: 'openai', target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } },
      gemini: { provider: 'google', kinds: ['vertex'], target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', region: 'us-east5' } }
    }[family];
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { name: family, ...config } })).body;
    sts.rules.push({ provider: config.provider, exact: link.setup.subject });
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: [`${family}/*`], limits: { max_output_tokens: 100 } }] })).approve.body.credential;
    const asDevice = async input => {
      for (let nonce = null, i = 0; ; i++) {
        const answer = await call(env, 'POST', path, { headers: await device.headers('POST', path, credential, nonce), body: input });
        nonce = answer.headers.get('DPoP-Nonce');
        if (!(answer.status === 401 && nonce && i < 3)) return answer;
      }
    };
    const before = await balance('alice');
    const exchanges = sts.calls.length;
    expect(await asDevice(oversized)).toMatchObject({ status: 403, body: { code: 'output_limit_exceeded' } });
    expect(sts.calls).toHaveLength(exchanges);
    expect(vendorCalls).toHaveLength(0);
    expect(await balance('alice')).toBe(before);
    expect((await asDevice(body)).status).toBe(200);
    expect(vendorCalls).toHaveLength(1);
    expect(await balance('alice')).toBe(before - price('broker_fee'));
  });

  it('uses one complete matching grant for output and monthly caps, including dashboard-device grants', () => {
    const grant = (max, spend, actions = ['dba:models:invoke']) => ({ actions, limits: { max_output_tokens: max, ...(spend !== undefined ? { spend_usd_per_month: spend } : {}) } });
    const auth = grants => ({ device: { dba: true, payload: { cid: 'crd_test0001', grants } } });
    const check = grants => requireModelGrant(auth(grants), 'claude', message.model, { maxOutputTokens: 100 });
    // An unlimited monthly grant for short answers cannot pay for a longer answer.
    expect(check([grant(50), grant(100, 0.01)])).toEqual({ cid: 'crd_test0001', limit_microdollars: 10_000 });
    expect(check([grant(100, 0.01), grant(200, 0.02)])).toEqual({ cid: 'crd_test0001', limit_microdollars: 20_000 });
    expect(check([grant(100, 0.01), grant(200)])).toBeNull();
    expect(check([grant(undefined, 0.01)])).toEqual({ cid: 'crd_test0001', limit_microdollars: 10_000 });
    expect(() => check([grant(50, undefined, ['dba:session'])])).toThrow(/output tokens exceed/);
    expect(() => check([grant(50), { ...grant(200), resources: ['openai/*'] }])).toThrow(/output tokens exceed/);
    expect(() => check([grant(50), { ...grant(200), when: { not_after: 1 } }])).toThrow(/output tokens exceed/);
    expect(() => check([grant(50), { ...grant(200), require: { online: true, step_up: true } }])).toThrow(/output tokens exceed/);
  });

  it('enforces per-grant payer and link restrictions before charging, and auto-selects a single pinned link', async () => {
    const one = await liveLink('alice', 'one');
    const two = await liveLink('alice', 'two');
    const three = await liveLink('alice', 'three');
    const callAs = async (device, cred, body = message) => {
      for (let nonce = null, i = 0; ; i++) {
        const answer = await call(env, 'POST', '/api/v1/claude/messages', { headers: await device.headers('POST', '/api/v1/claude/messages', cred, nonce), body });
        nonce = answer.headers.get('DPoP-Nonce');
        if (!(answer.status === 401 && nonce && i < 3)) return answer;
      }
    };

    // Payer restriction: excluding "link" fails free before exchange.
    const balanceOnly = await newDevice();
    const balanceCred = (await enroll(env, 'alice', balanceOnly, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { payers: ['balance'] } }] })).approve.body.credential;
    const before = await balance('alice');
    const exchanges = sts.calls.length;
    expect(await callAs(balanceOnly, balanceCred, { ...message, link: one.id })).toMatchObject({ status: 403, body: { code: 'payer_not_granted', payer: 'link' } });
    expect(sts.calls).toHaveLength(exchanges);
    expect(await balance('alice')).toBe(before);

    // Pinned link: auto-selects when omitted, refuses other links free.
    const pinned = await newDevice();
    const pinnedCred = (await enroll(env, 'alice', pinned, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { payers: ['linked', 'link'], links: [one.id] } }] })).approve.body.credential;
    const beforePinned = await balance('alice');
    expect(await callAs(pinned, pinnedCred, { ...message, link: two.id })).toMatchObject({ status: 403, body: { code: 'link_not_granted' } });
    expect(await balance('alice')).toBe(beforePinned);
    const ok = await callAs(pinned, pinnedCred);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('DBA-Link')).toBe(one.id);

    // Multi-grant: link_required lists only permitted links (never leaks three.id), and spend cap
    // comes strictly from grants permitting the chosen link.
    const multi = await newDevice();
    const cap = price('broker_fee') / 1e6;
    const multiCred = (await enroll(env, 'alice', multi, { aud: ['devicebasedauth.org'], grants: [
      { actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { links: [one.id] } },
      { actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { links: [two.id], spend_usd_per_month: cap } }
    ] })).approve.body.credential;
    const ambig = await callAs(multi, multiCred);
    expect(ambig).toMatchObject({ status: 409, body: { code: 'link_required' } });
    expect(ambig.body.links.sort()).toEqual([one.id, two.id].sort());
    expect(ambig.body.links).not.toContain(three.id);
    expect((await callAs(multi, multiCred, { ...message, link: two.id })).status).toBe(200);
    expect(await callAs(multi, multiCred, { ...message, link: two.id })).toMatchObject({ status: 402, body: { code: 'credential_budget_reached' } });
    expect((await callAs(multi, multiCred, { ...message, link: one.id })).status).toBe(200);

    // Auto-select with one unrestricted budgeted grant + one unmatchable pinned unlimited grant
    // still applies the matching grant's cap, not the unrelated pinned grant's unlimited spend.
    await call(env, 'DELETE', `/api/v1/links/${one.id}`, { auth: 'alice' });
    await call(env, 'DELETE', `/api/v1/links/${three.id}`, { auth: 'alice' });
    const mixed = await newDevice();
    const mixedCred = (await enroll(env, 'alice', mixed, { aud: ['devicebasedauth.org'], grants: [
      { actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { links: [one.id] } },
      { actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { spend_usd_per_month: cap } }
    ] })).approve.body.credential;
    expect((await callAs(mixed, mixedCred)).status).toBe(200);
    expect(await callAs(mixed, mixedCred)).toMatchObject({ status: 402, body: { code: 'credential_budget_reached' } });
  });

  it('maps vendor errors to the VX1 shape; the fee stands', async () => {
    await liveLink();
    vendorAnswer = () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'messages: at least one message is required' } }, { status: 400 });
    const before = await balance('alice');
    expect(await ask(message)).toMatchObject({ status: 400, body: { code: 'anthropic_400', error: 'messages: at least one message is required', anthropic: { type: 'error' } } });
    vendorAnswer = () => Response.json({ error: { message: 'bad token' } }, { status: 401 });
    expect((await ask(message)).status).toBe(502);
    expect(await balance('alice')).toBe(before - 2 * price('broker_fee'));
  });

  it('is off when d37_prices is turned off; quotes its fee; passes the floor', async () => {
    expect((await call(env, 'POST', '/api/v1/claude/messages?dry_run=1', { auth: 'alice', body: message })).body).toMatchObject({ dry_run: true, price_microdollars: price('broker_fee') });
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'site', scopes: ['models:invoke'] } })).body.secret;
    expect((await call(env, 'POST', '/api/v1/claude/messages', { auth: `ApiKey ${key}`, body: message })).body.code).toBe('no_payer');
    expect((await call({ ...env, ENVIRONMENT: 'production', PROVIDER_FLAGS: '{"d37_prices":false}' }, 'POST', '/api/v1/claude/messages', { auth: `ApiKey ${key}`, body: message })).body.code).toBe('prices_pending');
    expect(passesFloor('broker_fee')).toBe(true);
  });

  it('chooses links and cleans bodies as pure functions', () => {
    const l = (id, status = 'live', provider = 'anthropic', operations = ['messages']) => ({ id, status, provider, operations });
    expect(chooseLink('claude', [l('a', 'verifying'), l('b')]).id).toBe('b');
    expect(chooseLink('claude', [l('a', 'at_limit')]).id).toBe('a');
    expect(chooseLink('claude', [l('a'), l('b')], undefined, ['b']).id).toBe('b');
    expect(() => chooseLink('claude', [l('a'), l('b')], 'a', ['b'])).toThrow(/limits\.links/);
    expect(() => chooseLink('claude', [l('a')], undefined, ['b'])).toThrow(/limits\.links/);
    expect(() => chooseLink('claude', [l('a', 'at_limit'), l('b')])).toThrow(/More than one link/);
    expect(() => chooseLink('claude', [l('g', 'live', 'google', ['vertex'])], 'g')).toThrow(/cannot serve/);
    expect(cleanBrokerRequest('claude', { ...message, link: 'lnk_0123456789ABCDEF' })).toMatchObject({ link: 'lnk_0123456789ABCDEF', body: message });
  });
});
