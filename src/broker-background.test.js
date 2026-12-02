import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { ORIGIN } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { BROKER_RESPONSE_TTL_MS } from './services/broker.js';

// STATUS B17 VX10: OpenAI background responses through the broker, against the fake STS (VX14) and
// a fake Responses endpoint that keeps background responses until they are deleted.

let env; let sts; let vendorCalls; let kept;
beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"openai_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  vendorCalls = []; kept = new Map();
  const responses = async (url, init) => {
    const u = new URL(String(url));
    if (!u.pathname.includes('/v1/responses')) return null;
    const body = init.body ? JSON.parse(init.body) : undefined;
    vendorCalls.push({ url: String(url), method: init.method, headers: init.headers, body });
    const [, id, action] = /\/responses(?:\/([^/]+))?(?:\/(cancel))?$/.exec(u.pathname);
    if (!id) {
      const made = { id: `resp_${kept.size + 1}`, object: 'response', status: body.background ? 'queued' : 'completed', model: body.model, background: Boolean(body.background) };
      if (body.background) kept.set(made.id, made);
      return Response.json(made);
    }
    const found = kept.get(id);
    if (!found) return Response.json({ error: { message: 'No response found' } }, { status: 404 });
    if (init.method === 'DELETE') { kept.delete(id); return Response.json({ id, object: 'response.deleted', deleted: true }); }
    if (u.searchParams.get('stream') === 'true') return new Response(`event: response.completed\ndata: {"sequence_number":${Number(u.searchParams.get('starting_after') ?? 0) + 1}}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    if (action === 'cancel') found.status = 'cancelled';
    return Response.json(found);
  };
  env.PROVIDER_FETCH = combineFetchers(responses, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'openai', name: 'OpenAI', target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } } })).body;
  sts.rules.push({ provider: 'openai', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
});

const input = { model: 'gpt-5-mini', max_output_tokens: 200, input: 'Write a long essay' };
const respond = body => call(env, 'POST', '/api/v1/openai/responses', { auth: 'alice', body });
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

describe('broker background responses (VX10)', () => {
  it('runs a response in the background, stored at the vendor, and retrieves, cancels and deletes it through the same link', async () => {
    const before = await balance();
    const m = meter(env);
    const made = await respond({ ...input, background: true });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    expect(made.body).toMatchObject({ id: 'resp_1', status: 'queued' });
    expect(vendorCalls[0].body).toMatchObject({ background: true, store: true });

    m.reset();
    const polled = await call(env, 'GET', '/api/v1/openai/responses/resp_1', { auth: 'alice' });
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(polled.status).toBe(200);
    expect(polled.body.status).toBe('queued');
    expect(polled.headers.get('DBA-Link')).toBe(made.headers.get('DBA-Link'));
    expect(vendorCalls[1]).toMatchObject({ url: 'https://api.openai.com/v1/responses/resp_1', method: 'GET' });
    expect(vendorCalls[1].headers.Authorization).toMatch(/^Bearer openai-token-/);

    expect((await call(env, 'POST', '/api/v1/openai/responses/resp_1/cancel', { auth: 'alice' })).body.status).toBe('cancelled');
    expect(vendorCalls[2]).toMatchObject({ url: 'https://api.openai.com/v1/responses/resp_1/cancel', method: 'POST' });

    m.reset();
    expect((await call(env, 'DELETE', '/api/v1/openai/responses/resp_1', { auth: 'alice' })).body.deleted).toBe(true);
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    expect(kept.size).toBe(0);
    // Forgotten here too, so nothing more is charged or sent.
    expect((await call(env, 'GET', '/api/v1/openai/responses/resp_1', { auth: 'alice' })).body.code).toBe('response_not_found');
    expect(vendorCalls).toHaveLength(4);
    expect(await balance()).toBe(before - 4 * price('broker_fee'));
    const spend = (await call(env, 'GET', '/api/v1/links', { auth: 'alice' })).body.items[0].spend_month;
    expect(spend).toMatchObject({ microdollars: 4 * price('broker_fee'), calls: 4, broker_fee: 4, link_token: 0 });
  });

  it('resumes a background response as a stream, forwarding only stream and starting_after', async () => {
    await respond({ ...input, background: true });
    const before = await balance();
    const resumed = await call(env, 'GET', '/api/v1/openai/responses/resp_1?stream=true&starting_after=7', { auth: 'alice' });
    expect(resumed.headers.get('Content-Type')).toBe('text/event-stream');
    expect(resumed.body).toContain('"sequence_number":8');
    expect(vendorCalls.at(-1).url).toBe('https://api.openai.com/v1/responses/resp_1?stream=true&starting_after=7');
    for (const bad of ['?stream=false', '?starting_after=3', '?stream=true&starting_after=-1', '?stream=true&include=x']) {
      expect((await call(env, 'GET', `/api/v1/openai/responses/resp_1${bad}`, { auth: 'alice' })).body.code).toBe('invalid_request');
    }
    expect(await balance()).toBe(before - price('broker_fee'));
  });

  it('keeps store false except for background responses, and does not stream them', async () => {
    expect((await respond(input)).status).toBe(200);
    expect(vendorCalls[0].body.store).toBe(false);
    expect((await respond({ ...input, store: true })).body.code).toBe('store_not_allowed');
    expect((await respond({ ...input, background: true, store: false })).body.code).toBe('store_not_allowed');
    expect((await respond({ ...input, background: true, store: true })).status).toBe(200);
    expect((await respond({ ...input, background: true, stream: true })).body.error).toMatch(/not streamed/);
    expect((await respond({ ...input, background: 'yes' })).body.code).toBe('invalid_request');
    expect((await call(env, 'POST', '/api/v1/claude/messages', { auth: 'alice', body: { model: 'claude-haiku-4-5', max_tokens: 10, messages: [], background: true } })).body.code).toBe('invalid_request');
  });

  it('only reaches responses this account made, within their 30 days, and checks the model grant', async () => {
    await respond({ ...input, background: true });
    const before = await balance();
    expect((await call(env, 'GET', '/api/v1/openai/responses/resp_99', { auth: 'alice' })).body.code).toBe('response_not_found');
    expect((await call(env, 'GET', '/api/v1/openai/responses/resp_1', { auth: 'bob' })).body.code).toBe('response_not_found');
    expect((await call(env, 'GET', '/api/v1/openai/responses/not-an-id', { auth: 'alice' })).body.code).toBe('invalid_response_id');
    expect(await balance()).toBe(before);

    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['openai/gpt-4o-*'] }] })).approve.body.credential;
    const path = '/api/v1/openai/responses/resp_1';
    let answer = await call(env, 'GET', path, { headers: await device.headers('GET', path, credential) });
    const nonce = answer.headers.get('DPoP-Nonce');
    if (answer.status === 401 && nonce) answer = await call(env, 'GET', path, { headers: await device.headers('GET', path, credential, nonce) });
    expect(answer).toMatchObject({ status: 403, body: { code: 'model_not_granted' } });
    const wrongLink = await newDevice();
    const wrongCred = (await enroll(env, 'alice', wrongLink, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['openai/*'], limits: { links: ['lnk_0000000000000000'] } }] })).approve.body.credential;
    let denied = await call(env, 'GET', path, { headers: await wrongLink.headers('GET', path, wrongCred) });
    if (denied.status === 401 && denied.headers.get('DPoP-Nonce')) denied = await call(env, 'GET', path, { headers: await wrongLink.headers('GET', path, wrongCred, denied.headers.get('DPoP-Nonce')) });
    expect(denied).toMatchObject({ status: 403, body: { code: 'link_not_granted' } });

    const later = Date.now() + BROKER_RESPONSE_TTL_MS + 1000;
    const realNow = Date.now;
    Date.now = () => later;
    try { expect((await call(env, 'GET', path, { auth: 'alice' })).body.code).toBe('response_not_found'); }
    finally { Date.now = realNow; }
  });
});
