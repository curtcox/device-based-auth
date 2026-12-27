import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';

// task B14 OA8 §11.4, B13 AN8, B17 VX10: OpenAI Batches and Anthropic Message Batches on the broker.

let env; let sts; let openaiBatches; let claudeBatches;

beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"openai_wif":true,"anthropic_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  openaiBatches = new Map();
  claudeBatches = new Map();
  let seq = 1;

  const fakeVendors = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();

    if (u.startsWith('https://api.openai.com/v1/batches')) {
      const body = init.body ? JSON.parse(init.body) : null;
      const path = new URL(u).pathname;
      if (method === 'GET' && path === '/v1/batches') return Response.json({ object: 'list', data: [...openaiBatches.values()] });
      if (method === 'POST' && path === '/v1/batches') {
        const id = `batch_test_${seq++}`;
        const row = { id, object: 'batch', status: 'in_progress', endpoint: body.endpoint, input_file_id: body.input_file_id, completion_window: body.completion_window };
        openaiBatches.set(id, row);
        return Response.json(row);
      }
      if (method === 'POST' && path.endsWith('/cancel')) {
        const id = path.split('/')[3];
        const row = openaiBatches.get(id);
        if (!row) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        row.status = 'cancelling';
        return Response.json(row);
      }
      if (method === 'GET') {
        const id = path.split('/')[3];
        const row = openaiBatches.get(id);
        if (!row) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        return Response.json(row);
      }
    }

    if (u.startsWith('https://api.anthropic.com/v1/messages/batches')) {
      const body = init.body ? JSON.parse(init.body) : null;
      const path = new URL(u).pathname;
      if (method === 'GET' && path === '/v1/messages/batches') return Response.json({ data: [...claudeBatches.values()] });
      if (method === 'POST' && path === '/v1/messages/batches') {
        const id = `msgbatch_test_${seq++}`;
        const row = { id, type: 'message_batch', processing_status: 'in_progress', request_counts: { processing: body.requests.length } };
        claudeBatches.set(id, row);
        return Response.json(row);
      }
      if (method === 'POST' && path.endsWith('/cancel')) {
        const id = path.split('/')[4];
        const row = claudeBatches.get(id);
        if (!row) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        row.processing_status = 'canceling';
        return Response.json(row);
      }
      if (method === 'GET') {
        const id = path.split('/')[4];
        const row = claudeBatches.get(id);
        if (!row) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        return Response.json(row);
      }
    }
    return null;
  };

  env.PROVIDER_FETCH = combineFetchers(fakeVendors, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function liveOpenaiLink(operations = ['responses', 'batches']) {
  const link = (await call(env, 'POST', '/api/v1/links', {
    auth: 'alice',
    body: { provider: 'openai', name: 'OpenAI', operations, target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } }
  })).body;
  sts.rules.push({ provider: 'openai', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link.id;
}

async function liveAnthropicLink(operations = ['messages', 'batches']) {
  const link = (await call(env, 'POST', '/api/v1/links', {
    auth: 'alice',
    body: { provider: 'anthropic', name: 'Anthropic', operations, target: { organization_id: 'org_anth', workspace_id: 'wrkspc_01', federation_rule_id: 'fdrl_test1234' } }
  })).body;
  sts.rules.push({ provider: 'anthropic', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link.id;
}

describe('Broker Batches API (OA8 §11.4, AN8)', () => {
  it('creates, lists, retrieves, and cancels OpenAI batches through an OpenAI link', async () => {
    const linkId = await liveOpenaiLink();
    const created = await call(env, 'POST', '/api/v1/openai/batches', {
      auth: 'alice',
      body: { link: linkId, input_file_id: 'file-abc12345', endpoint: '/v1/responses', completion_window: '24h', metadata: { job: 'nightly' } }
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ id: 'batch_test_1', status: 'in_progress', endpoint: '/v1/responses' });
    expect(created.headers.get('DBA-Payer')).toBe('link');
    expect(created.headers.get('DBA-Link')).toBe(linkId);
    expect(created.headers.get('DBA-Cost-Microdollars')).toBe(String(price('broker_fee')));

    const list = await call(env, 'GET', `/api/v1/openai/batches?limit=10&link=${linkId}`, { auth: 'alice' });
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);

    const read = await call(env, 'GET', `/api/v1/openai/batches/${created.body.id}`, { auth: 'alice' });
    expect(read.status).toBe(200);
    expect(read.body.id).toBe(created.body.id);

    const cancelled = await call(env, 'POST', `/api/v1/openai/batches/${created.body.id}/cancel`, { auth: 'alice' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelling');

    // Invalid endpoint and bad batch id rejected before charging.
    expect((await call(env, 'POST', '/api/v1/openai/batches', { auth: 'alice', body: { input_file_id: 'file-abc12345', endpoint: '/v1/files' } })).status).toBe(400);
    expect((await call(env, 'GET', '/api/v1/openai/batches/not_a_batch', { auth: 'alice' })).status).toBe(404);
  });

  it('creates, lists, retrieves, and cancels Claude message batches and enforces device grants', async () => {
    const linkId = await liveAnthropicLink();
    const device = await newDevice();
    const cred = (await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:models:invoke'], resources: ['claude-batches/claude-haiku-*'], limits: { max_output_tokens: 1024 } }]
    })).approve.body.credential;

    const callAsDevice = async (method, path, body) => {
      const headers = await device.headers(method, path, cred);
      return call(env, method, path, { headers, body });
    };

    // Allowed model & max_tokens succeeds.
    const ok = await callAsDevice('POST', '/api/v1/claude/batches', {
      link: linkId,
      requests: [{ custom_id: 'req-1', params: { model: 'claude-haiku-4-5', max_tokens: 512, messages: [{ role: 'user', content: 'hi' }] } }]
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id: 'msgbatch_test_1', processing_status: 'in_progress' });

    // Unlisted model in a batch item is refused before vendor call.
    const deniedModel = await callAsDevice('POST', '/api/v1/claude/batches', {
      link: linkId,
      requests: [{ custom_id: 'req-1', params: { model: 'claude-opus-4-6', max_tokens: 512, messages: [{ role: 'user', content: 'hi' }] } }]
    });
    expect(deniedModel.status).toBe(403);
    expect(deniedModel.body.code).toBe('model_not_granted');

    // Excessive max_tokens is refused.
    const deniedTokens = await callAsDevice('POST', '/api/v1/claude/batches', {
      link: linkId,
      requests: [{ custom_id: 'req-1', params: { model: 'claude-haiku-4-5', max_tokens: 4096, messages: [{ role: 'user', content: 'hi' }] } }]
    });
    expect(deniedTokens.status).toBe(403);
    expect(deniedTokens.body.code).toBe('output_limit_exceeded');

    // Forbidden param (mcp_servers) is refused.
    const forbidden = await call(env, 'POST', '/api/v1/claude/batches', {
      auth: 'alice',
      body: { requests: [{ custom_id: 'req-1', params: { model: 'claude-haiku-4-5', max_tokens: 256, messages: [{ role: 'user', content: 'hi' }], mcp_servers: [] } }] }
    });
    expect(forbidden.status).toBe(400);

    // List, read, cancel as owner.
    expect((await call(env, 'GET', '/api/v1/claude/batches', { auth: 'alice' })).body.data).toHaveLength(1);
    expect((await call(env, 'GET', `/api/v1/claude/batches/${ok.body.id}`, { auth: 'alice' })).body.id).toBe(ok.body.id);
    expect((await call(env, 'POST', `/api/v1/claude/batches/${ok.body.id}/cancel`, { auth: 'alice' })).body.processing_status).toBe('canceling');
  });
});
