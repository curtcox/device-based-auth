import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price, operatorPrice, passesFloor } from './utils/pricing.js';
import { forgetOperatorTokens, OPERATOR_OVERHEAD_TOKENS } from './services/broker-operator.js';

// task B17 VX10: inline images and documents in operator-paid calls, held by the vendor's own
// token count (operator-media.js) instead of the request's bytes.

const FEE = price('broker_fee');
const MEDIA = price('operator_media');
const GOOGLE_TARGET = { project_number: '123456789', pool_id: 'dba-pool', provider_id: 'dba-prov', project_id: 'dba-operator', region: 'us-central1' };
const VERTEX = 'https://us-central1-aiplatform.googleapis.com/v1/projects/dba-operator/locations/us-central1/publishers/google/models/';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PDF = 'JVBERi0xLjQKJcfsj6IKMSAwIG9iago8PD4+CmVuZG9iagp0cmFpbGVyCjw8Pj4KJSVFT0YK';

let env; let sts; let calls; let counts; let screened; let count; let moderation; const realNow = Date.now; let t;

beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  forgetOperatorTokens();
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"anthropic_wif":true,"openai_wif":true,"operator_payers":true}';
  env.DBA_OPERATOR_PAYERS = JSON.stringify({ anthropic: { organization_id: 'org_operator', federation_rule_id: 'fdrl_operator' }, openai: { identity_provider_id: 'idp_operator', service_account_id: 'svc_operator' }, google: GOOGLE_TARGET });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  sts.rules.push({ provider: 'anthropic', exact: 'dba:operator:anthropic' }, { provider: 'openai', exact: 'dba:operator:openai' }, { provider: 'google', exact: 'dba:operator:google' });
  calls = []; counts = []; screened = [];
  count = () => Response.json({ input_tokens: 3000 });
  moderation = () => Response.json({ results: [{ flagged: false, categories: { violence: false }, category_scores: { violence: 0.01 } }] });
  const usage = { input_tokens: 2900, output_tokens: 40 };
  const vendor = async (url, init) => {
    const u = String(url);
    if (u === 'https://api.anthropic.com/v1/messages/count_tokens' || u === 'https://api.openai.com/v1/responses/input_tokens' || u.endsWith(':countTokens')) {
      counts.push({ url: u, headers: init.headers, body: JSON.parse(init.body) }); return count(u);
    }
    if (u === 'https://api.openai.com/v1/moderations') { screened.push(JSON.parse(init.body)); return moderation(JSON.parse(init.body)); }
    if (u === 'https://api.anthropic.com/v1/messages') { calls.push(JSON.parse(init.body)); return Response.json({ id: 'msg_1', type: 'message', content: [], usage }); }
    if (u === 'https://api.openai.com/v1/responses') { calls.push(JSON.parse(init.body)); return Response.json({ id: 'resp_1', output: [], usage }); }
    if (u.startsWith(VERTEX)) { calls.push(JSON.parse(init.body)); return Response.json({ candidates: [], usageMetadata: { promptTokenCount: 2900, candidatesTokenCount: 40 } }); }
    return null;
  };
  env.PROVIDER_FETCH = combineFetchers(vendor, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const ask = body => call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body });
const respond = body => call(env, 'POST', '/api/v1/openai/responses', { auth: 'alice', body });
const generate = body => call(env, 'POST', '/api/v1/gemini/generate', { auth: 'alice', body });
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } };
const claude = content => ({ model: 'claude-haiku-5-5', max_tokens: 100, payer: 'balance', messages: [{ role: 'user', content }] });
const openai = content => ({ model: 'gpt-6.2-sol', max_output_tokens: 100, payer: 'balance', input: [{ role: 'user', content }] });
const pngUrl = `data:image/png;base64,${PNG}`;

describe('operator-paid calls with inline media (VX10)', () => {
  it('prices operator_media at its floor', () => {
    expect(passesFloor('operator_media')).toBe(true);
  });

  it('holds a Claude image by Anthropic\'s token count and charges operator_media with the fee', async () => {
    const before = await balance();
    const streamed = await ask({ ...claude([image, { type: 'text', text: 'What is this?' }]), stream: true, thinking: { type: 'enabled', budget_tokens: 1024 } });
    expect(streamed.status, JSON.stringify(streamed.body)).toBe(200);
    expect(counts).toHaveLength(1);
    expect(counts[0].headers.Authorization).toMatch(/^Bearer /);
    expect(counts[0].headers['anthropic-version']).toBe('2023-06-01');
    // Only the members the counting endpoint takes.
    expect(Object.keys(counts[0].body).sort()).toEqual(['messages', 'model', 'thinking']);
    const hold = operatorPrice('claude', 'claude-haiku-5-5', { input: 0, cache_write: 3000 + OPERATOR_OVERHEAD_TOKENS, cache_read: 0, output: 100 });
    expect(Number(streamed.headers.get('DBA-Hold-Microdollars'))).toBe(hold);
    expect(Number(streamed.headers.get('DBA-Cost-Microdollars'))).toBe(FEE + MEDIA);
    const paid = await ask(claude([image]));
    expect(paid.status).toBe(200);
    expect(Number(paid.headers.get('DBA-Cost-Microdollars'))).toBe(FEE + MEDIA + operatorPrice('claude', 'claude-haiku-5-5', { input: 2900, cache_write: 0, cache_read: 0, output: 40 }));
    expect(await balance()).toBeLessThan(before);
  });

  it('takes Claude PDFs, plain-text documents and images in tool results; text-only calls are not counted', async () => {
    const pdf = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: PDF }, title: 'a.pdf' };
    const text = { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'hello' } };
    expect((await ask(claude([pdf, text]))).status).toBe(200);
    const result = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'shot' }, image] }] }];
    expect((await ask({ ...claude('x'), messages: result })).status).toBe(200);
    expect(counts).toHaveLength(2);
    expect((await ask(claude('Say hi'))).status).toBe(200);
    expect(counts).toHaveLength(2);
  });

  it('refuses media by URL or file, malformed data and too many items, free', async () => {
    const before = await balance();
    const refuse = async (body, code = 'content_not_supported') => expect(await ask(body)).toMatchObject({ status: 400, body: { code } });
    await refuse(claude([{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }]));
    await refuse(claude([{ type: 'image', source: { type: 'file', file_id: 'file_1' } }]));
    await refuse(claude([{ type: 'image', source: { type: 'base64', media_type: 'image/tiff', data: PNG } }]));
    await refuse(claude([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'not base64!' } }]));
    await refuse(claude([{ type: 'document', source: { type: 'url', url: 'https://example.com/a.pdf' } }]));
    await refuse(claude([{ ...image, extra: 1 }]));
    await refuse(claude(Array(21).fill(image)), 'too_much_media');
    expect(counts).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(await balance()).toBe(before);
  });

  it('sends nothing and charges nothing when the vendor cannot count, and passes on a refused read', async () => {
    const before = await balance();
    count = () => new Response('busy', { status: 500 });
    expect(await ask(claude([image]))).toMatchObject({ status: 503, body: { code: 'token_count_unavailable' } });
    count = () => Response.json({ input_tokens: -1 });
    expect(await ask(claude([image]))).toMatchObject({ status: 503, body: { code: 'token_count_unavailable' } });
    count = () => Response.json({ type: 'error', error: { message: 'Could not process image' } }, { status: 400 });
    expect(await ask(claude([image]))).toMatchObject({ status: 400, body: { code: 'media_refused' } });
    expect(calls).toHaveLength(0);
    expect(await balance()).toBe(before);
  });

  it('counts and screens each OpenAI image, refusing flagged ones and files', async () => {
    const ok = await respond(openai([{ type: 'input_text', text: 'What is this?' }, { type: 'input_image', image_url: pngUrl, detail: 'low' }]));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(counts[0].url).toBe('https://api.openai.com/v1/responses/input_tokens');
    expect(counts[0].body.payer).toBeUndefined();
    expect(screened).toEqual([
      { model: 'omni-moderation-latest', input: ['What is this?'] },
      { model: 'omni-moderation-latest', input: [{ type: 'image_url', image_url: { url: pngUrl } }] }
    ]);
    expect(Number(ok.headers.get('DBA-Cost-Microdollars'))).toBe(FEE + MEDIA + operatorPrice('openai', 'gpt-6.2-sol', { input: 2900, cache_write: 0, cache_read: 0, output: 40 }));

    moderation = body => Response.json({ results: [{ flagged: typeof body.input[0] !== 'string', categories: { violence: typeof body.input[0] !== 'string' }, category_scores: { violence: 0.95 } }] });
    expect(await respond(openai([{ type: 'input_image', image_url: pngUrl }]))).toMatchObject({ status: 400, body: { code: 'content_flagged', categories: ['violence'] } });
    expect(calls).toHaveLength(1);

    const before = await balance();
    expect(await respond(openai([{ type: 'input_file', file_data: `data:application/pdf;base64,${PDF}`, filename: 'a.pdf' }]))).toMatchObject({ status: 400, body: { code: 'content_not_supported' } });
    expect(await respond(openai([{ type: 'input_image', image_url: 'https://example.com/a.png' }]))).toMatchObject({ status: 400, body: { code: 'content_not_supported' } });
    expect(await respond(openai([{ type: 'input_image', file_id: 'file_1' }]))).toMatchObject({ status: 400, body: { code: 'content_not_supported' } });
    expect(await respond(openai(Array(5).fill({ type: 'input_image', image_url: pngUrl })))).toMatchObject({ status: 400, body: { code: 'too_much_media', limit: 4 } });
    expect(await balance()).toBe(before);
  });

  it('counts Gemini inline data on Vertex', async () => {
    count = () => Response.json({ totalTokens: 1290, totalBillableCharacters: 12 });
    const body = { model: 'gemini-4-hydrogen', payer: 'balance', generationConfig: { maxOutputTokens: 100, temperature: 0.2 }, contents: [{ role: 'user', parts: [{ text: 'Summarize' }, { inlineData: { mimeType: 'application/pdf', data: PDF } }] }] };
    const done = await generate(body);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(counts[0].url).toBe(`${VERTEX}gemini-4-hydrogen:countTokens`);
    expect(Object.keys(counts[0].body)).toEqual(['contents']);
    expect(Number(done.headers.get('DBA-Cost-Microdollars'))).toBe(FEE + MEDIA + operatorPrice('gemini', 'gemini-4-hydrogen', { input: 2900, cache_write: 0, cache_read: 0, output: 40 }));
    const video = { ...body, contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'video/mp4', data: PDF } }] }] };
    expect(await generate(video)).toMatchObject({ status: 400, body: { code: 'content_not_supported' } });
  });
});
