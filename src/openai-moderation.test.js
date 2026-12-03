import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';
import { forgetOperatorTokens } from './services/broker-operator.js';

// STATUS B17 VX10, OA8 §11.4: POST /api/v1/openai/moderations runs OpenAI's free moderation in
// devicebasedauth.org's own OpenAI organization for sites screening what their users publish.

let env; let sts; let screened; let verdicts; const realNow = Date.now; let t;

beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  forgetOperatorTokens();
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"openai_wif":true,"operator_payers":true}';
  env.DBA_OPERATOR_PAYERS = JSON.stringify({ openai: { identity_provider_id: 'idp_operator', service_account_id: 'svc_operator' } });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  sts.rules.push({ provider: 'openai', exact: 'dba:operator:openai' });
  screened = [];
  verdicts = input => input.map(() => ({ flagged: false, categories: { violence: false }, category_scores: { violence: 0.02 } }));
  const vendor = async (url, init) => {
    if (String(url) !== 'https://api.openai.com/v1/moderations') return null;
    const body = JSON.parse(init.body);
    screened.push({ headers: init.headers, body });
    return Response.json({ id: 'modr_1', model: 'omni-moderation-latest', results: verdicts(body.input) });
  };
  env.PROVIDER_FETCH = combineFetchers(vendor, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const moderate = (body, auth = 'alice') => call(env, 'POST', '/api/v1/openai/moderations', { auth, body });

describe('POST /api/v1/openai/moderations', () => {
  it('screens texts with the operator token and answers verdicts and refusals, charging moderation', async () => {
    const before = await balance();
    const ok = await moderate({ input: ['hello', 'world'] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ model: 'omni-moderation-latest', flagged: false, refused: [], threshold: 0.8, results: [{ flagged: false }, { flagged: false }] });
    expect(screened[0].headers.Authorization).toMatch(/^Bearer openai-token-/);
    expect(screened[0].body).toEqual({ model: 'omni-moderation-latest', input: ['hello', 'world'] });
    expect(Number(ok.headers.get('DBA-Cost-Microdollars'))).toBe(price('moderation'));
    expect(await balance()).toBe(before - price('moderation'));

    verdicts = () => [{ flagged: true, categories: { harassment: true, violence: true }, category_scores: { harassment: 0.95, violence: 0.3 } }];
    const flagged = await moderate({ input: 'x' });
    expect(flagged.body).toMatchObject({ flagged: true, refused: ['harassment'], results: [{ flagged: true, categories: { harassment: true, violence: true } }] });
  });

  it('refuses bad input free, and answers 503 when OpenAI cannot screen', async () => {
    const before = await balance();
    for (const body of [{}, { input: [] }, { input: [''] }, { input: Array(33).fill('a') }, { input: 'a'.repeat(32_769) }, { input: 'a', extra: 1 }]) {
      expect((await moderate(body)).body.code).toBe('invalid_request');
    }
    expect((await moderate({ input: 'a', model: 'text-moderation-latest' })).body.code).toBe('model_not_offered');
    expect(await balance()).toBe(before);
    verdicts = () => [];
    const down = await moderate({ input: 'a' });
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('moderation_unavailable');
  });

  it('is off with the operator payer', async () => {
    env.PROVIDER_FLAGS = '{"openai_wif":true}';
    const off = await moderate({ input: 'a' });
    expect(off.status).toBe(409);
    expect(off.body.code).toBe('payer_not_available');
    expect(screened).toHaveLength(0);
  });

  it('takes a device credential naming the model and balance, within its monthly limit', async () => {
    const callAs = async (device, cred, body) => {
      for (let nonce = null, i = 0; ; i++) {
        const answer = await call(env, 'POST', '/api/v1/openai/moderations', { headers: await device.headers('POST', '/api/v1/openai/moderations', cred, nonce), body });
        nonce = answer.headers.get('DPoP-Nonce');
        if (!(answer.status === 401 && nonce && i < 3)) return answer;
      }
    };
    const credFor = async (device, grant) => (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], ...grant }] })).approve.body.credential;
    const other = await newDevice();
    expect((await callAs(other, await credFor(other, { resources: ['openai/gpt-6-luna'], limits: { payers: ['balance'] } }), { input: 'a' })).body.code).toBe('model_not_granted');
    const linkOnly = await newDevice();
    expect((await callAs(linkOnly, await credFor(linkOnly, { resources: ['openai/omni-moderation-latest'] }), { input: 'a' })).body.code).toBe('payer_not_granted');
    // A limit of two calls' fees.
    const capped = await newDevice();
    const cred = await credFor(capped, { resources: ['openai/omni-moderation-latest'], limits: { payers: ['balance'], spend_usd_per_month: 2 * price('moderation') / 1e6 } });
    expect((await callAs(capped, cred, { input: 'a' })).status).toBe(200);
    expect((await callAs(capped, cred, { input: 'b' })).status).toBe(200);
    expect((await callAs(capped, cred, { input: 'c' })).body.code).toBe('credential_budget_reached');
  });
});
