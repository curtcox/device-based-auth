import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price, operatorPrice } from './utils/pricing.js';
import { operatorListCost, OPERATOR_MODELS } from './utils/cost-policy.js';
import { forgetOperatorTokens, operatorHold } from './services/broker-operator.js';
import { moderationInput, moderationTexts } from './services/operator-moderation.js';

// task B17 VX10 (OA7, GO13 operator parts): operator-paid OpenAI Responses and Gemini on Vertex,
// with the list prices checked 2026-12-02 in OPERATOR_MODELS.

const FEE = price('broker_fee');
const GOOGLE_TARGET = { project_number: '123456789', pool_id: 'dba-pool', provider_id: 'dba-prov', project_id: 'dba-operator', region: 'us-central1' };
const VERTEX = 'https://us-central1-aiplatform.googleapis.com/v1/projects/dba-operator/locations/us-central1/publishers/google/models/';
let env; let sts; let calls; let answer; let screened; let moderation; const realNow = Date.now; let t;

beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  forgetOperatorTokens();
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"openai_wif":true,"operator_payers":true}';
  env.DBA_OPERATOR_PAYERS = JSON.stringify({ openai: { identity_provider_id: 'idp_operator', service_account_id: 'svc_operator' }, google: GOOGLE_TARGET });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  sts.rules.push({ provider: 'openai', exact: 'dba:operator:openai' }, { provider: 'google', exact: 'dba:operator:google' });
  calls = []; screened = [];
  moderation = () => Response.json({ id: 'modr_1', model: 'omni-moderation-latest', results: [{ flagged: false, categories: { violence: false }, category_scores: { violence: 0.01 } }] });
  const vendor = async (url, init) => {
    const u = String(url);
    if (u === 'https://api.openai.com/v1/moderations') { screened.push({ headers: init.headers, body: JSON.parse(init.body) }); return moderation(); }
    if (u !== 'https://api.openai.com/v1/responses' && !u.startsWith(VERTEX)) return null;
    calls.push({ url: u, headers: init.headers, body: JSON.parse(init.body) });
    return answer(u);
  };
  env.PROVIDER_FETCH = combineFetchers(vendor, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const respond = body => call(env, 'POST', '/api/v1/openai/responses', { auth: 'alice', body });
const generate = body => call(env, 'POST', '/api/v1/gemini/generate', { auth: 'alice', body });
const response = { model: 'gpt-6.2-sol', max_output_tokens: 200, input: 'Say hi', payer: 'balance' };
const gemini = { model: 'gemini-4-hydrogen', generationConfig: { maxOutputTokens: 200 }, contents: [{ role: 'user', parts: [{ text: 'Say hi' }] }], payer: 'balance' };
const text = s => new Response(s, { headers: { 'Content-Type': 'text/event-stream' } });

describe('operator-paid OpenAI and Gemini calls', () => {
  it('lists the checked vendor rates, cache writes never below input', () => {
    // gpt-6.2-sol: $2 in, $0.10 cached, $2.50 30-minute write, $10 out; dearer above 272K.
    expect(operatorListCost('openai', 'gpt-6.2-sol', { input: 1000, cache_write: 1000, cache_read: 1000, output: 100 })).toBe(2000 + 2500 + 100 + 1000);
    expect(operatorListCost('openai', 'gpt-6.2-sol', { input: 300_000, cache_write: 0, cache_read: 0, output: 0 })).toBe(1_200_000);
    expect(operatorListCost('gemini', 'gemini-4-carbon', { input: 1000, cache_write: 0, cache_read: 0, output: 1000 })).toBe(4400 + 22000);
    for (const models of Object.values(OPERATOR_MODELS)) {
      for (const r of Object.values(models)) for (const rate of [r, r.long].filter(Boolean)) expect(rate.cache_write).toBeGreaterThanOrEqual(rate.input);
    }
  });

  it('charges an OpenAI response for its usage, 12-hour cache writes at twice the 30-minute rate', async () => {
    answer = () => Response.json({ id: 'resp_1', output: [], usage: { input_tokens: 1500, input_tokens_details: { cached_tokens: 300, cache_write_tokens: 200, cache_write_tokens_details: { ttl_30m_tokens: 150, ttl_12h_tokens: 50 } }, output_tokens: 80 } });
    const before = await balance();
    const paid = await respond(response);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    const tokens = operatorPrice('openai', 'gpt-6.2-sol', { input: 1000, cache_write: 250, cache_read: 300, output: 80 });
    expect(Number(paid.headers.get('DBA-Token-Cost-Microdollars'))).toBe(tokens);
    expect(await balance()).toBe(before - FEE - tokens);
    const sent = calls[0];
    expect(sent.headers.Authorization).toMatch(/^Bearer openai-token-/);
    expect(sent.body).toMatchObject({ store: false, safety_identifier: expect.stringMatching(/^dba_[0-9a-f]{32}$/) });
    expect(sent.body.payer).toBeUndefined();
    expect(sent.body.metadata).toBeUndefined();
  });

  it('settles an OpenAI stream from response.completed', async () => {
    answer = () => text([
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}\n\n',
      'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":700,"input_tokens_details":{"cached_tokens":0},"output_tokens":40}}}\n\n'
    ].join(''));
    const before = await balance();
    const streamed = await respond({ ...response, stream: true });
    expect(streamed.status).toBe(200);
    expect(streamed.body).toContain('output_text.delta');
    expect(await balance()).toBe(before - FEE - operatorPrice('openai', 'gpt-6.2-sol', { input: 700, cache_write: 0, cache_read: 0, output: 40 }));
  });

  it('refuses OpenAI requests the hold cannot bound, free', async () => {
    const before = await balance();
    expect(await respond({ ...response, service_tier: 'priority' })).toMatchObject({ status: 400, body: { code: 'operator_not_allowed', members: ['service_tier'] } });
    expect(await respond({ ...response, input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://example.com/a.png' }] }] })).toMatchObject({ status: 400, body: { code: 'content_not_supported' } });
    expect(await respond({ ...response, input: [{ role: 'user', content: [{ type: 'input_text', text: 'x', prompt_cache_breakpoint: { mode: 'explicit', ttl: '12h' } }] }] })).toMatchObject({ status: 400, body: { code: 'operator_not_allowed' } });
    // Built-in tools are refused before anything else: operator-paid calls never opt in to them.
    expect(await respond({ ...response, tools: [{ type: 'web_search' }] })).toMatchObject({ status: 403, body: { code: 'tools_not_granted' } });
    expect(await respond({ ...response, model: 'gpt-5.5-pro' })).toMatchObject({ status: 400, body: { code: 'model_not_offered' } });
    env.PROVIDER_FLAGS = '{"operator_payers":true,"openai_wif":false}';
    expect(await respond(response)).toMatchObject({ status: 409, body: { code: 'payer_not_available' } });
    expect(calls).toHaveLength(0);
    expect(await balance()).toBe(before);
  });

  it('calls Gemini in the operator\'s Vertex project and charges thinking as output', async () => {
    answer = () => Response.json({ candidates: [{ content: { parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 900, cachedContentTokenCount: 100, candidatesTokenCount: 30, thoughtsTokenCount: 70, totalTokenCount: 1000 } });
    const before = await balance();
    const paid = await generate(gemini);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(calls[0].url).toBe(`${VERTEX}gemini-4-hydrogen:generateContent`);
    expect(calls[0].headers.Authorization).toMatch(/^Bearer google-/);
    expect(calls[0].body).toEqual({ generationConfig: gemini.generationConfig, contents: gemini.contents });
    const tokens = operatorPrice('gemini', 'gemini-4-hydrogen', { input: 800, cache_write: 0, cache_read: 100, output: 100 });
    expect(await balance()).toBe(before - FEE - tokens);
  });

  it('settles a Gemini stream from its last usageMetadata', async () => {
    answer = () => text([
      'data: {"candidates":[{"content":{"parts":[{"text":"h"}]}}],"usageMetadata":{"promptTokenCount":500,"totalTokenCount":500}}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"i"}]}}],"usageMetadata":{"promptTokenCount":500,"candidatesTokenCount":20,"thoughtsTokenCount":5,"totalTokenCount":525}}\n\n'
    ].join(''));
    const before = await balance();
    const streamed = await generate({ ...gemini, stream: true });
    expect(streamed.status).toBe(200);
    expect(calls[0].url).toBe(`${VERTEX}gemini-4-hydrogen:streamGenerateContent?alt=sse`);
    expect(await balance()).toBe(before - FEE - operatorPrice('gemini', 'gemini-4-hydrogen', { input: 500, cache_write: 0, cache_read: 0, output: 25 }));
  });

  it('refuses Gemini media, grounding, extra candidates and non-text answers, free', async () => {
    const before = await balance();
    const media = { ...gemini, contents: [{ role: 'user', parts: [{ fileData: { fileUri: 'gs://b/a.mp4', mimeType: 'video/mp4' } }] }] };
    expect(await generate(media)).toMatchObject({ status: 400, body: { code: 'content_not_supported' } });
    expect(await generate({ ...gemini, tools: [{ googleSearch: {} }] })).toMatchObject({ status: 403, body: { code: 'tools_not_granted' } });
    expect(await generate({ ...gemini, generationConfig: { maxOutputTokens: 200, candidateCount: 4 } })).toMatchObject({ status: 400, body: { code: 'operator_not_allowed' } });
    expect(await generate({ ...gemini, generationConfig: { maxOutputTokens: 200, responseModalities: ['IMAGE'] } })).toMatchObject({ status: 400, body: { code: 'operator_not_allowed' } });
    expect(await generate({ ...gemini, generationConfig: { maxOutputTokens: 200, speechConfig: {} } })).toMatchObject({ status: 400, body: { code: 'operator_not_allowed' } });
    // Without a project and region for Vertex, Gemini is not offered operator-paid.
    env.DBA_OPERATOR_PAYERS = JSON.stringify({ google: { ...GOOGLE_TARGET, region: undefined } });
    expect(await generate(gemini)).toMatchObject({ status: 409, body: { code: 'payer_not_available' } });
    expect(calls).toHaveLength(0);
    expect(await balance()).toBe(before);
  });

  it('holds the dearer write rate for every prompt byte', () => {
    const { payer: _payer, ...body } = { ...gemini, model: 'gemini-4-neon' };
    const hold = operatorHold(env, 'gemini', 'gemini-4-neon', body, 200);
    const bytes = new TextEncoder().encode(JSON.stringify(body)).length + 4096;
    expect(hold).toBe(operatorPrice('gemini', 'gemini-4-neon', { input: 0, cache_write: bytes, cache_read: 0, output: 200 }));
  });
});

describe('moderation before operator-paid OpenAI calls (OA7 §11.3)', () => {
  const flags = (scores, flagged = Object.keys(scores)) => () => Response.json({ results: [{ flagged: true, categories: Object.fromEntries(Object.keys(scores).map(k => [k, flagged.includes(k)])), category_scores: scores }] });
  const ok = () => Response.json({ id: 'resp_1', output: [], usage: { input_tokens: 10, output_tokens: 5 } });

  it('screens every text with the operator token and refuses high-confidence flags, fee only', async () => {
    answer = ok;
    const body = { ...response, instructions: 'Be brief', input: [
      { role: 'user', content: [{ type: 'input_text', text: 'first' }] },
      { type: 'function_call', call_id: 'c1', name: 'f', arguments: '{"q":"args"}' },
      { type: 'function_call_output', call_id: 'c1', output: 'tool said' }
    ] };
    expect((await respond(body)).status).toBe(200);
    expect(screened).toHaveLength(1);
    expect(screened[0].headers.Authorization).toMatch(/^Bearer openai-token-/);
    expect(screened[0].body).toEqual({ model: 'omni-moderation-latest', input: ['Be brief\n\nfirst\n\n{"q":"args"}\n\ntool said'] });

    moderation = flags({ violence: 0.93, harassment: 0.4 });
    calls = [];
    const before = await balance();
    const refused = await respond(body);
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'content_flagged', categories: ['violence'] });
    expect(JSON.stringify(refused.body)).not.toContain('tool said');
    expect(Number(refused.headers.get('DBA-Cost-Microdollars'))).toBe(FEE);
    expect(await balance()).toBe(before - FEE);
    expect(calls).toHaveLength(0);

    // A low-confidence flag goes ahead; sexual/minors never does.
    moderation = flags({ violence: 0.5 });
    expect((await respond(response)).status).toBe(200);
    moderation = flags({ 'sexual/minors': 0.2 });
    expect((await respond(response)).body.categories).toEqual(['sexual/minors']);
  });

  it('never sends an unscreened call, and leaves Gemini alone', async () => {
    answer = ok;
    for (const fail of [() => new Response('{}', { status: 500 }), () => Response.json({ results: [] }), () => { throw new TypeError('down'); }]) {
      moderation = fail;
      const before = await balance();
      const out = await respond(response);
      expect(out.status).toBe(503);
      expect(out.body.code).toBe('moderation_unavailable');
      expect(await balance()).toBe(before - FEE);
    }
    expect(calls).toHaveLength(0);
    answer = () => Response.json({ candidates: [], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } });
    screened = [];
    expect((await generate(gemini)).status).toBe(200);
    expect(screened).toHaveLength(0);
  });

  it('packs long requests into one request without dropping text', () => {
    const long = 'x'.repeat(40_000);
    expect(moderationInput([long]).map(s => s.length)).toEqual([32_768, 7_232]);
    const huge = moderationInput(['y'.repeat(33 * 32_768 + 5)]);
    expect(huge).toHaveLength(32);
    expect(huge.join('').length).toBe(33 * 32_768 + 5);
    expect(moderationTexts({ input: '   ' })).toEqual([]);
  });
});
