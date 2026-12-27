import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, meter, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { cleanOpenaiWebhookCreate } from './api/openai-webhooks.js';

// task B17 VX4(b), B14 OA9 §12.1: OpenAI webhook endpoint registration by API through an OpenAI link.

let env; let sts; let openaiCalls; let subethaCalls; let endpoints; let subethaOk;

beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"openai_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  openaiCalls = [];
  subethaCalls = [];
  endpoints = new Map();
  subethaOk = true;
  let seq = 1;

  const fakeOpenai = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith('https://api.openai.com/v1/webhook_endpoints')) return null;
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    openaiCalls.push({ method, url: u, headers: init.headers, body });
    if (method === 'GET') {
      return Response.json({ object: 'list', data: [...endpoints.values()] });
    }
    if (method === 'POST') {
      const id = `we_test_${seq++}`;
      const created = { id, object: 'webhook_endpoint', name: body.name, url: body.url, events: body.events, status: 'enabled', secret: `whsec_secret_${id}` };
      endpoints.set(id, created);
      return Response.json(created, { status: 200 });
    }
    if (method === 'DELETE') {
      const id = u.split('/').pop();
      if (!endpoints.has(id)) return Response.json({ error: { message: 'Not found' } }, { status: 404 });
      endpoints.delete(id);
      return Response.json({ id, deleted: true });
    }
    return null;
  };

  env.PROVIDER_FETCH = combineFetchers(fakeOpenai, sts.fetcher);
  env.SUBETHA_FETCH = async (url, init = {}) => {
    subethaCalls.push({ method: init.method, url: String(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    return subethaOk ? Response.json({ ok: true }) : Response.json({ error: 'refused' }, { status: 500 });
  };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function liveOpenaiLink(operations = ['responses', 'webhooks']) {
  const link = (await call(env, 'POST', '/api/v1/links', {
    auth: 'alice',
    body: { provider: 'openai', name: 'OpenAI', operations, target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } }
  })).body;
  sts.rules.push({ provider: 'openai', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link;
}

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

describe('OpenAI webhook endpoint registration (VX4(b), OA9 §12.1)', () => {
  const payload = { name: 'SubEtha ingest', url: 'https://subetha.us/v1/ingest/openai/ing_1234', events: ['response.completed', 'batch.completed'] };

  it('stays off behind openai_wif and refuses agent browsers on writes', async () => {
    const off = Object.assign(await testEnv(), { PROVIDER_FLAGS: '{"openai_wif":false}' });
    const res = await call(off, 'GET', '/api/v1/openai/webhooks', { auth: 'alice' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('provider_not_available');

    const agentPost = await call(env, 'POST', '/api/v1/openai/webhooks', {
      auth: 'alice', headers: { 'Signature-Agent': '"https://chatgpt.com"' }, body: payload
    });
    expect(agentPost.status).toBe(403);
    expect(agentPost.body.code).toBe('agent_not_allowed');

    const agentDel = await call(env, 'DELETE', '/api/v1/openai/webhooks/we_test_1', {
      auth: 'alice', headers: { 'Signature-Agent': '"https://chatgpt.com"' }
    });
    expect(agentDel.status).toBe(403);
    expect(agentDel.body.code).toBe('agent_not_allowed');
  });

  it('creates, lists (without secrets), and deletes OpenAI webhook endpoints via link and enforces link operation allow-list', async () => {
    const noHookLink = await liveOpenaiLink(['responses']);
    const refused = await call(env, 'POST', '/api/v1/openai/webhooks', { auth: 'alice', body: { ...payload, link: noHookLink.id } });
    expect(refused.status).toBe(409);
    expect(openaiCalls).toHaveLength(0);

    const link = await liveOpenaiLink(['responses', 'webhooks']);
    const before = await balance();
    const m = meter(env);
    const created = await call(env, 'POST', '/api/v1/openai/webhooks', { auth: 'alice', body: { ...payload, link: link.id } });
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.trust_change.doRequests);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.headers.get('Cache-Control')).toBe('no-store');
    expect(created.body).toMatchObject({ id: 'we_test_1', name: payload.name, url: payload.url, events: payload.events, secret: 'whsec_secret_we_test_1', link: link.id, cost_microdollars: price('trust_change') });
    expect(await balance()).toBe(before - price('trust_change'));

    // GET strips secret
    const listed = await call(env, 'GET', `/api/v1/openai/webhooks?link=${link.id}`, { auth: 'alice' });
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0].id).toBe('we_test_1');
    expect(listed.body.items[0].secret).toBeUndefined();

    // DELETE removes endpoint
    const removed = await call(env, 'DELETE', `/api/v1/openai/webhooks/we_test_1?link=${link.id}`, { auth: 'alice' });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ id: 'we_test_1', deleted: true });
    expect(endpoints.size).toBe(0);
  });

  it('hands the returned signing secret straight to SubEtha write-only without echoing it, and rolls back on SubEtha failure', async () => {
    const link = await liveOpenaiLink(['webhooks']);
    const subetha = { secret_url: 'https://subetha.us/v1/ingest-sources/ing_1234/secret', authorization: 'Bearer se_tok_test' };

    const created = await call(env, 'POST', '/api/v1/openai/webhooks', { auth: 'alice', body: { ...payload, link: link.id, subetha } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.secret).toBeUndefined();
    expect(JSON.stringify(created.body)).not.toContain('whsec_');
    expect(created.body.secret_delivered_to).toBe('subetha.us');
    expect(subethaCalls).toHaveLength(1);
    expect(subethaCalls[0]).toMatchObject({ method: 'PATCH', url: subetha.secret_url, body: { secret: 'whsec_secret_we_test_1' } });

    // When SubEtha refuses the secret, DBA rolls back the OpenAI endpoint
    subethaOk = false;
    const failed = await call(env, 'POST', '/api/v1/openai/webhooks', { auth: 'alice', body: { ...payload, link: link.id, subetha } });
    expect(failed.status).toBe(502);
    expect(failed.body.code).toBe('subetha_ingest_failed');
    expect(endpoints.has('we_test_2')).toBe(false);
    expect(openaiCalls.some(c => c.method === 'DELETE' && c.url.endsWith('/we_test_2'))).toBe(true);
  });

  it('validates create inputs strictly', () => {
    const prod = { ENVIRONMENT: 'production' };
    expect(() => cleanOpenaiWebhookCreate({ ...payload, url: 'http://subetha.us/v1/ingest/openai/1' }, prod)).toThrow(/https/);
    expect(() => cleanOpenaiWebhookCreate({ ...payload, url: 'https://user:pass@subetha.us/x' }, prod)).toThrow(/credentials/);
    expect(() => cleanOpenaiWebhookCreate({ ...payload, events: [] }, prod)).toThrow(/events/);
    expect(() => cleanOpenaiWebhookCreate({ ...payload, events: ['BAD EVENT'] }, prod)).toThrow(/event type/);
    expect(() => cleanOpenaiWebhookCreate({ ...payload, extra: 1 }, prod)).toThrow(/Unknown/);
    expect(() => cleanOpenaiWebhookCreate({ ...payload, subetha: { secret_url: 'https://evil.example/v1/ingest-sources/1', authorization: 'Bearer abcdefgh' } }, prod)).toThrow(/SubEtha/);
  });
});
