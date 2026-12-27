import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';

// task B14 OA8 §11.4, B13 AN11 §12.3, B17 VX10: OpenAI Vector Stores and Anthropic Files API on the broker.

let env; let sts; let vectorStores; let vsFiles; let claudeFilesStore; let lastHeaders;

beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"openai_wif":true,"anthropic_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  vectorStores = new Map();
  vsFiles = new Map();
  claudeFilesStore = new Map([
    ['file_report_01', {
      meta: { id: 'file_report_01', type: 'file', filename: 'q4-report.pdf', mime_type: 'application/pdf', size_bytes: 16 },
      bytes: new TextEncoder().encode('%PDF-1.7-SAMPLE!')
    }]
  ]);
  lastHeaders = null;
  let seq = 1;

  const fakeVendors = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || 'GET').toUpperCase();
    lastHeaders = Object.fromEntries(new Headers(init.headers || {}).entries());

    if (u.hostname === 'api.openai.com') {
      if (u.pathname === '/v1/files' && method === 'POST') {
        const id = `file-up-${seq++}`;
        return Response.json({ id, object: 'file', purpose: 'assistants', bytes: 42 });
      }
      if (u.pathname === '/v1/vector_stores' && method === 'GET') {
        return Response.json({ object: 'list', data: [...vectorStores.values()] });
      }
      if (u.pathname === '/v1/vector_stores' && method === 'POST') {
        const body = JSON.parse(init.body);
        const id = `vs_test_${seq++}`;
        const row = { id, object: 'vector_store', name: body.name || '', status: 'completed' };
        vectorStores.set(id, row);
        vsFiles.set(id, new Map());
        return Response.json(row);
      }
      const vsFileMatch = /^\/v1\/vector_stores\/([^/]+)\/files(?:\/([^/]+))?$/.exec(u.pathname);
      if (vsFileMatch) {
        const [, id, fid] = vsFileMatch;
        const map = vsFiles.get(id);
        if (!map) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        if (method === 'GET') return Response.json({ object: 'list', data: [...map.values()] });
        if (method === 'POST') {
          const body = JSON.parse(init.body);
          const rec = { id: body.file_id, object: 'vector_store.file', vector_store_id: id, status: 'completed', attributes: body.attributes || {} };
          map.set(body.file_id, rec);
          return Response.json(rec);
        }
        if (method === 'DELETE' && fid) {
          map.delete(fid);
          return Response.json({ id: fid, object: 'vector_store.file.deleted', deleted: true });
        }
      }
      const vsMatch = /^\/v1\/vector_stores\/([^/]+)$/.exec(u.pathname);
      if (vsMatch) {
        const id = vsMatch[1];
        const row = vectorStores.get(id);
        if (!row) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        if (method === 'GET') return Response.json(row);
        if (method === 'DELETE') {
          vectorStores.delete(id);
          vsFiles.delete(id);
          return Response.json({ id, object: 'vector_store.deleted', deleted: true });
        }
      }
    }

    if (u.hostname === 'api.anthropic.com' && u.pathname.startsWith('/v1/files')) {
      if (u.pathname === '/v1/files' && method === 'GET') {
        return Response.json({ data: [...claudeFilesStore.values()].map(v => v.meta) });
      }
      const contentMatch = /^\/v1\/files\/([^/]+)\/content$/.exec(u.pathname);
      if (contentMatch && method === 'GET') {
        const item = claudeFilesStore.get(contentMatch[1]);
        if (!item) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        return new Response(item.bytes, { status: 200, headers: { 'Content-Type': item.meta.mime_type } });
      }
      const fileMatch = /^\/v1\/files\/([^/]+)$/.exec(u.pathname);
      if (fileMatch) {
        const item = claudeFilesStore.get(fileMatch[1]);
        if (!item) return Response.json({ error: { message: 'not found' } }, { status: 404 });
        if (method === 'GET') return Response.json(item.meta);
        if (method === 'DELETE') {
          claudeFilesStore.delete(fileMatch[1]);
          return Response.json({ id: fileMatch[1], type: 'file_deleted' });
        }
      }
    }
    return null;
  };

  env.PROVIDER_FETCH = combineFetchers(fakeVendors, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function liveOpenaiLink(operations = ['vector_stores']) {
  const link = (await call(env, 'POST', '/api/v1/links', {
    auth: 'alice',
    body: { provider: 'openai', name: 'OpenAI VS', operations, target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } }
  })).body;
  sts.rules.push({ provider: 'openai', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link.id;
}

async function liveAnthropicLink(operations = ['files']) {
  const link = (await call(env, 'POST', '/api/v1/links', {
    auth: 'alice',
    body: { provider: 'anthropic', name: 'Anthropic Files', operations, target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_test1234' } }
  })).body;
  sts.rules.push({ provider: 'anthropic', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link.id;
}

describe('OpenAI Vector Stores on the model broker (B14 OA8 §11.4)', () => {
  it('requires non-ZDR acknowledgement, syncs inline HashBin pages, enforces grants and bills broker_fee', async () => {
    const linkId = await liveOpenaiLink();

    // Missing acknowledge_non_zdr is refused free before touching OpenAI.
    const refused = await call(env, 'POST', '/api/v1/openai/vector_stores', {
      auth: 'alice',
      body: { link: linkId, name: 'HashBin KB' }
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('non_zdr_not_acknowledged');

    // Create vector store with disclosure acknowledged.
    const created = await call(env, 'POST', '/api/v1/openai/vector_stores', {
      auth: 'alice',
      body: { link: linkId, name: 'HashBin KB', acknowledge_non_zdr: true }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.headers.get('DBA-ZDR-Eligible')).toBe('false');
    expect(created.headers.get('DBA-Cost-Microdollars')).toBe(String(price('broker_fee')));
    const vsId = created.body.id;

    // Upload + attach an inline HashBin page in one call.
    const synced = await call(env, 'POST', `/api/v1/openai/vector_stores/${vsId}/files`, {
      auth: 'alice',
      body: {
        link: linkId,
        filename: 'ops-runbook.md',
        content: '# Ops Runbook\nPublished on hashbin.org.',
        attributes: { hashbin_alias: 'ops-runbook', cid: '256t_abc' },
        acknowledge_non_zdr: true
      }
    });
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    expect(synced.headers.get('DBA-ZDR-Eligible')).toBe('false');
    expect(synced.body.vector_store_id).toBe(vsId);
    expect(synced.body.attributes.hashbin_alias).toBe('ops-runbook');
    const fileId = synced.body.id;

    // Device grant scoped to this vector store may read/list it, but cannot touch another store.
    const device = await newDevice();
    const { approve } = await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:models:invoke'], resources: [`openai-vector-stores/${vsId}`] }]
    });
    const listOk = await call(env, 'GET', `/api/v1/openai/vector_stores/${vsId}/files`, {
      headers: await device.headers('GET', `/api/v1/openai/vector_stores/${vsId}/files`, approve.body.credential)
    });
    expect(listOk.status).toBe(200);
    expect(listOk.body.data).toHaveLength(1);

    const wrongStore = await call(env, 'GET', '/api/v1/openai/vector_stores/vs_other_999', {
      headers: await device.headers('GET', '/api/v1/openai/vector_stores/vs_other_999', approve.body.credential)
    });
    expect(wrongStore.status).toBe(403);

    // Detach file and delete vector store.
    expect((await call(env, 'DELETE', `/api/v1/openai/vector_stores/${vsId}/files/${fileId}`, { auth: 'alice' })).status).toBe(200);
    expect((await call(env, 'DELETE', `/api/v1/openai/vector_stores/${vsId}`, { auth: 'alice' })).status).toBe(200);
  });
});

describe('Anthropic Files API on the model broker (B13 AN11 §12.3)', () => {
  it('lists, reads metadata, downloads content with SHA-256 and files-api beta header, enforces grants and deletes', async () => {
    const linkId = await liveAnthropicLink();

    const list = await call(env, 'GET', `/api/v1/claude/files?link=${linkId}`, { auth: 'alice' });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.data[0].id).toBe('file_report_01');
    expect(lastHeaders['anthropic-beta']).toBe('files-api-2025-04-14');

    // Device grant scoped to file_report_01 can download its bytes + SHA-256, but not another file.
    const device = await newDevice();
    const { approve } = await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:models:invoke'], resources: ['claude-files/file_report_01'] }]
    });
    const dlPath = '/api/v1/claude/files/file_report_01/content';
    const dl = await call(env, 'GET', dlPath, {
      headers: await device.headers('GET', dlPath, approve.body.credential)
    });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('Content-Type')).toBe('application/pdf');
    expect(dl.headers.get('Content-Disposition')).toBe('attachment');
    expect(dl.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(dl.headers.get('DBA-Content-SHA256')).toMatch(/^[0-9a-f]{64}$/);
    expect(dl.headers.get('DBA-Cost-Microdollars')).toBe(String(price('broker_fee')));
    expect(dl.body).toBe('%PDF-1.7-SAMPLE!');

    const denied = await call(env, 'GET', '/api/v1/claude/files/file_other_99/content', {
      headers: await device.headers('GET', '/api/v1/claude/files/file_other_99/content', approve.body.credential)
    });
    expect(denied.status).toBe(403);

    // Delete file.
    const del = await call(env, 'DELETE', '/api/v1/claude/files/file_report_01', { auth: 'alice' });
    expect(del.status).toBe(200);
    expect(del.body.type).toBe('file_deleted');
  });
});
