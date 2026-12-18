import { expect, it, vi } from 'vitest';
import { testEnv, call, enroll, newDevice } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { verifyPublishedDomain } from '../docs/samples/domain-proof.mjs';
import worker from './index.js';

it('verifies the exact domain document and refuses redirects before charging', async () => {
  const fetcher = vi.fn(async () => Response.redirect('https://other.example/proof', 302));
  const env = await testEnv({ DOMAIN_FETCH: fetcher });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1000000 } });
  const body = { name: 'site.example', namespace: 'site', catalog: [{ action: 'site:read', description: 'Read' }] };
  const before = await call(env, 'GET', '/api/v1/account', { auth: 'alice' });
  expect((await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body })).body.code).toBe('domain_unverified');
  expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before.body.balance_microdollars);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith('https://site.example/.well-known/devicebasedauth.json', expect.objectContaining({ redirect: 'manual' }));
  fetcher.mockImplementation(async () => Response.json({ account: 'alice' }));
  expect((await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body })).status).toBe(200);
});

it.each([false, true])('runs the documented publish, verify and cleanup example (MCP: %s)', async mcp => {
  const publisher = 'https://publisher.example.org/api/dba/domain-proof';
  const etag = '"published-proof"';
  let document;
  const env = await testEnv({ DOMAIN_FETCH: () => document ? Response.json(document) : new Response(null, { status: 404 }) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1000000 } });
  const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['audiences:write'] } })).body.secret;
  const result = await verifyPublishedDomain({
    publisher, publisherKey: 'publisher-test-key', authorization: `ApiKey ${key}`, mcp, origin: 'http://localhost:8787',
    request: async (url, init) => {
      if (url.href !== publisher) return worker.fetch(new Request(url, init), env);
      expect(init.headers['X-DBA-Domain-Proof-Key']).toBe('publisher-test-key');
      if (init.method === 'PUT') {
        document = JSON.parse(init.body);
        return new Response(null, { status: 200, headers: { ETag: etag } });
      }
      if (init.method === 'GET') return Response.json(document, { headers: { ETag: etag } });
      expect(init.method).toBe('DELETE');
      expect(init.headers['If-Match']).toBe(etag);
      document = undefined;
      return new Response(null, { status: 204 });
    }
  });
  expect(result).toMatchObject({ verified: true });
  expect(document).toBeUndefined();
});

it('checks the same short-lived account and hostname proof over REST, MCP and registration', async () => {
  let published;
  const fetcher = vi.fn(async () => published ? Response.json(published) : new Response(null, { status: 404 }));
  const env = await testEnv({ DOMAIN_FETCH: fetcher });
  const name = 'preview.example.org';
  const begin = `/api/v1/audiences/${name}/domain-proof`;
  const verify = `${begin}/verify`;
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1000000 } });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 1000000 } });

  const started = await call(env, 'POST', begin, { auth: 'alice' });
  expect(started.status).toBe(200);
  expect(started.body).toMatchObject({
    url: `https://${name}/.well-known/devicebasedauth.json`, cost_microdollars: 0,
    document: { format: 'dba-domain-proof/1', hostname: name, account: 'alice' }
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect((await call(env, 'POST', `${verify}?dry_run=1`, { auth: 'alice' })).body.price_microdollars).toBe(price('read'));
  expect(fetcher).not.toHaveBeenCalled();
  expect((await call(env, 'POST', verify, { auth: 'alice' })).body)
    .toMatchObject({ verified: false, reason: 'missing', cost_microdollars: price('read') });

  published = started.body.document;
  expect((await call(env, 'POST', verify, { auth: 'bob' })).body.reason).toBe('account_mismatch');
  const siblingVerify = verify.replace(name, 'production.example.org');
  expect((await call(env, 'POST', siblingVerify, { auth: 'alice' })).body.reason).toBe('hostname_mismatch');
  published = { ...published, hostname: 'production.example.org' };
  expect((await call(env, 'POST', siblingVerify, { auth: 'alice' })).body.reason).toBe('hostname_mismatch');
  published = started.body.document;

  const mcp = await call(env, 'POST', '/mcp', { auth: 'alice', body: {
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'verify_audience_domain_proof', arguments: { name } }
  } });
  expect(JSON.parse(mcp.body.result.content[0].text)).toMatchObject({ verified: true, expires_at: started.body.expires_at });
  const registration = await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body: {
    name, namespace: 'preview', catalog: [{ action: 'preview:read', description: 'Read' }]
  } });
  expect(registration.body).toMatchObject({ name, owner: 'alice', verified: true });
});

it('issues distinct publication tags to simultaneous requests for the same account and hostname', async () => {
  const env = await testEnv();
  const path = '/api/v1/audiences/preview.example.org/domain-proof';
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  try {
    const [first, second] = await Promise.all([
      call(env, 'POST', path, { auth: 'alice' }),
      call(env, 'POST', path, { auth: 'alice' })
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body.expires_at).toBe(second.body.expires_at);
    expect(first.body.document.challenge).not.toBe(second.body.document.challenge);
  } finally { now.mockRestore(); }
});

it('rejects expired proofs and scopes proof instructions to the device grant resource', async () => {
  const name = 'staging.example.org';
  let published;
  const env = await testEnv({ DOMAIN_FETCH: () => Response.json(published) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1000000 } });
  const path = `/api/v1/audiences/${name}/domain-proof`;
  const device = await newDevice();
  const { approve } = await enroll(env, 'alice', device, {
    aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:audiences:write'], resources: [name] }]
  });
  const headers = target => device.headers('POST', target, approve.body.credential);
  expect((await call(env, 'POST', path, { headers: await headers(path) })).status).toBe(200);
  const other = path.replace(name, 'production.example.org');
  expect((await call(env, 'POST', other, { headers: await headers(other) })).body.code).toBe('insufficient_scope');
  const started = await call(env, 'POST', path, { auth: 'alice' });
  published = started.body.document;
  const now = vi.spyOn(Date, 'now').mockReturnValue((started.body.expires_at + 1) * 1000);
  try {
    expect((await call(env, 'POST', `${path}/verify`, { auth: 'alice' })).body.reason).toBe('invalid_or_expired_challenge');
  } finally {
    now.mockRestore();
  }
});
