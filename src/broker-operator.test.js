import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter, runAlarms, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price, operatorPrice, passesFloor, OPERATOR_MARKUP } from './utils/pricing.js';
import { OPERATIONS, COST_POLICY } from './utils/cost-policy.js';
import { forgetOperatorTokens, operatorHold } from './services/broker-operator.js';
import { HOLD_STALE_MS } from './durable-objects/account/operator-payer.js';

// task B17 VX10: operator-paid model calls (payer `balance`) against the fake STS (VX14) and a
// fake Anthropic Messages endpoint. The operator's organization trusts dba:operator:anthropic.

const FEE = price('broker_fee');
let env; let sts; let vendorCalls; let vendorAnswer; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  forgetOperatorTokens();
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"anthropic_wif":true,"operator_payers":true}';
  env.DBA_OPERATOR_PAYERS = '{"anthropic":{"organization_id":"org_operator","federation_rule_id":"fdrl_operator"}}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  sts.rules.push({ provider: 'anthropic', exact: 'dba:operator:anthropic' });
  vendorCalls = [];
  vendorAnswer = body => Response.json({ id: 'msg_1', type: 'message', model: body.model, content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 } });
  const messages = async (url, init) => {
    if (String(url) !== 'https://api.anthropic.com/v1/messages') return null;
    const body = JSON.parse(init.body); vendorCalls.push({ headers: init.headers, body });
    return vendorAnswer(body);
  };
  env.PROVIDER_FETCH = combineFetchers(messages, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const message = { model: 'claude-haiku-5-5', max_tokens: 100, messages: [{ role: 'user', content: 'Say hi' }] };
const ask = (body, auth = 'alice') => call(env, 'POST', '/api/v1/claude/messages', { auth, body });
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const tokensFor = usage => operatorPrice('claude', 'claude-haiku-5-5', usage);

describe('operator-paid model calls (VX10 payer balance)', () => {
  it('prices tokens at 1.64 × list cost plus a fixed part that passes the floor', () => {
    expect(passesFloor('operator_tokens')).toBe(true);
    expect(OPERATOR_MARKUP * COST_POLICY.revenueKept).toBeGreaterThanOrEqual(COST_POLICY.minimumMargin);
    // Haiku 5.5: $0.10 in, $0.50 out per million; 1,000 in and 50 out cost 125 µ$ at list.
    expect(tokensFor({ input: 1000, cache_write: 0, cache_read: 0, output: 50 })).toBe(Math.ceil(1.64 * 125) + price('operator_tokens'));
    // Above 100k prompt tokens the long-context rates apply.
    expect(tokensFor({ input: 200_000, cache_write: 0, cache_read: 0, output: 0 })).toBe(Math.ceil(1.64 * 100_000) + price('operator_tokens'));
  });

  it('charges the fee and the reported usage, through the operator\'s own organization', async () => {
    const before = await balance();
    const m = meter(env);
    const answer = await ask({ ...message, payer: 'balance' });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const counts = m.read();
    expect(counts.doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests + OPERATIONS.operator_tokens.doRequests);
    expect(counts.rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites + OPERATIONS.operator_tokens.rowWrites);
    const tokens = tokensFor({ input: 1000, cache_write: 0, cache_read: 0, output: 50 });
    expect(answer.headers.get('DBA-Payer')).toBe('balance');
    expect(answer.headers.get('DBA-Link')).toBeNull();
    expect(Number(answer.headers.get('DBA-Token-Cost-Microdollars'))).toBe(tokens);
    expect(Number(answer.headers.get('DBA-Cost-Microdollars'))).toBe(FEE + tokens);
    expect(await balance()).toBe(before - FEE - tokens);
    expect(vendorCalls[0].headers.Authorization).toMatch(/^Bearer anthropic-token-/);
    // payer is DBA's own member; the vendor sees a per-account id instead of the account.
    expect(vendorCalls[0].body.payer).toBeUndefined();
    expect(vendorCalls[0].body.metadata.user_id).toMatch(/^dba_[0-9a-f]{32}$/);
    // The fake STS has one rule: exactly the subject dba:operator:anthropic.
    expect(sts.calls.some(c => c.url === 'https://api.anthropic.com/v1/oauth/token')).toBe(true);
    const account = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body;
    expect(JSON.stringify(account)).not.toContain('bhold_');
  });

  it('settles a stream from its usage events once it ends', async () => {
    vendorAnswer = () => new Response([
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":400,"cache_creation_input_tokens":0,"cache_read_input_tokens":100,"output_tokens":1}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":30}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    ].join(''), { headers: { 'Content-Type': 'text/event-stream' } });
    const before = await balance();
    const response = await ask({ ...message, stream: true, payer: 'balance' });
    expect(response.status).toBe(200);
    expect(Number(response.headers.get('DBA-Hold-Microdollars'))).toBe(operatorHold(env, 'claude', message.model, { ...message, stream: true }, 100));
    expect(response.body).toContain('text_delta');
    expect(await balance()).toBe(before - FEE - tokensFor({ input: 400, cache_write: 0, cache_read: 100, output: 30 }));
  });

  it('never pays from the balance unless asked, and refuses what the hold cannot bound, free', async () => {
    const before = await balance();
    expect(await ask(message)).toMatchObject({ status: 402, body: { code: 'no_payer' } });
    expect(await ask({ ...message, payer: 'balance', link: 'lnk_0123456789ABCDEF' })).toMatchObject({ status: 400, body: { code: 'invalid_payer' } });
    expect(await ask({ ...message, payer: 'balance', model: 'claude-haiku-4-5' })).toMatchObject({ status: 400, body: { code: 'model_not_offered' } });
    expect(await ask({ ...message, payer: 'balance', speed: 'fast' })).toMatchObject({ status: 400, body: { code: 'operator_not_allowed', members: ['speed'] } });
    const image = { role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }] };
    expect(await ask({ ...message, payer: 'balance', messages: [image] })).toMatchObject({ status: 400, body: { code: 'content_not_supported' } });
    env.PROVIDER_FLAGS = '{"anthropic_wif":true}';
    expect(await ask({ ...message, payer: 'balance' })).toMatchObject({ status: 409, body: { code: 'payer_not_available' } });
    expect(vendorCalls).toHaveLength(0);
    expect(await balance()).toBe(before);
  });

  it('needs the whole hold in the balance, and charges only the fee when the vendor refuses', async () => {
    const before = await balance();
    expect(await ask({ ...message, payer: 'balance', max_tokens: 64_000, model: 'claude-fable-5-2' })).toMatchObject({ status: 200 });
    const afterOne = await balance();
    // Not enough for Fable's hold: refused before the vendor, free.
    const calls = vendorCalls.length;
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 1000 } });
    expect(await ask({ ...message, payer: 'balance', max_tokens: 64_000, model: 'claude-fable-5-2' }, 'bob')).toMatchObject({ status: 402, body: { code: 'insufficient_balance' } });
    expect(vendorCalls).toHaveLength(calls);
    vendorAnswer = () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }, { status: 400 });
    const refused = await ask({ ...message, payer: 'balance' });
    expect(refused.status).toBe(400);
    expect(Number(refused.headers.get('DBA-Cost-Microdollars'))).toBe(FEE);
    expect(await balance()).toBe(afterOne - FEE);
    expect(before).toBeGreaterThan(afterOne);
  });

  it('charges a hold nobody settled in full once it is stale', async () => {
    const before = await balance();
    const held = await env.ACCOUNTS.get(env.ACCOUNTS.idFromName('alice')).fetch(new Request('https://internal/', { method: 'POST', body: JSON.stringify({ op: 'broker-hold', family: 'claude', model: message.model, fee: FEE, hold: 5000 }) })).then(r => r.json());
    expect(held.hold_id).toMatch(/^bhold_/);
    expect(await balance()).toBe(before - FEE - 5000);
    t += HOLD_STALE_MS + 1;
    await runAlarms(env);
    expect(await balance()).toBe(before - FEE - 5000);
    const ledger = (await call(env, 'GET', '/api/v1/transactions', { auth: 'alice' })).body;
    expect(JSON.stringify(ledger)).toContain('operator_tokens');
  });

  it('uses balance from a device grant only where its limits.payers lists it, in its order', async () => {
    const callAs = async (device, cred, body) => {
      for (let nonce = null, i = 0; ; i++) {
        const answer = await call(env, 'POST', '/api/v1/claude/messages', { headers: await device.headers('POST', '/api/v1/claude/messages', cred, nonce), body });
        nonce = answer.headers.get('DPoP-Nonce');
        if (!(answer.status === 401 && nonce && i < 3)) return answer;
      }
    };
    const plain = await newDevice();
    const plainCred = (await enroll(env, 'alice', plain, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'] }] })).approve.body.credential;
    expect(await callAs(plain, plainCred, { ...message, payer: 'balance' })).toMatchObject({ status: 403, body: { code: 'payer_not_granted', payer: 'balance' } });
    expect(await callAs(plain, plainCred, message)).toMatchObject({ status: 402, body: { code: 'no_payer' } });
    // No live link, so the grant's second payer pays.
    const both = await newDevice();
    const bothCred = (await enroll(env, 'alice', both, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { payers: ['link', 'balance'], spend_usd_per_month: 1 } }] })).approve.body.credential;
    const paid = await callAs(both, bothCred, message);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.headers.get('DBA-Payer')).toBe('balance');
    // The monthly cap counts tokens too: a $1 cap does not cover Fable's hold.
    expect(await callAs(both, bothCred, { ...message, model: 'claude-fable-5-2', max_tokens: 64_000 })).toMatchObject({ status: 402, body: { code: 'credential_budget_reached' } });
  });
});
