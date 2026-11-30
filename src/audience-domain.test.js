import { expect, it, vi } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';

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
