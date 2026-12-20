import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async profile => profile.device }));
const { signInCommand } = await import('./commands/sign-in.js');
const { createClient } = await import('./client.js');
const { testEnv, call, enroll, newDevice, setFunds, worker, ORIGIN } = await import('../../test-utils/env.js');

// `dba sign-in` against the real API (spec/device-sign-in.md).
const SITE = 'portal.example'; let env; let printed;
const address = extra => `${ORIGIN}/oauth/authorize?${new URLSearchParams({ client_id: SITE, redirect_uri: 'https://portal.example/cb', response_type: 'code', scope: 'openid', state: 's', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', ...extra })}`;
beforeEach(async () => {
  printed = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  env = await testEnv({ DOMAIN_FETCH: async () => Response.json({ account: 'alice' }) });
  await setFunds(env, 'alice', 1_000_000);
  const made = await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body: { name: SITE, namespace: 'portal', catalog: [{ action: 'portal:sign-in', description: 'Sign in' }, { action: 'portal:ask', description: 'Ask' }], redirect_uris: ['https://portal.example/cb'], sign_in_subject: 'device' } });
  expect(made.body.error).toBeUndefined();
});
afterEach(() => vi.restoreAllMocks());

async function profile(grant) {
  const key = await newDevice();
  const { credential } = (await enroll(env, 'alice', key, { aud: [SITE], grants: [grant] })).approve.body;
  const fetch = (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} });
  return { origin: ORIGIN, device: { key, credential }, client: createClient({ origin: ORIGIN, fetch }) };
}
const run = (p, options = {}, where = address(), io) => signInCommand(p, { options, positionals: [where] }, io);

it('prints where to finish signing in, or why not', async () => {
  expect(await run(await profile({ actions: ['portal:sign-in'] }))).toBe(0);
  expect(printed.pop()).toMatch(/^https:\/\/portal\.example\/cb\?iss=.*&state=s&code=dbac_/);
  expect(await run(await profile({ actions: ['portal:ask'] }), { json: true })).toBe(1);
  expect(JSON.parse(printed.pop())).toMatchObject({ allow: false, code: 'forbidden', redirect: expect.stringContaining('access_denied') });
});

it('waits while a gate does', async () => {
  const p = await profile({ actions: ['portal:sign-in'], require: { gates: [{ any: ['owner'], timeout_s: 120 }] } });
  const sleep = async () => {
    const { items } = (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body;
    expect((await call(env, 'POST', `/api/v1/gate-requests/${items[0].id}/answer`, { auth: 'alice', body: { gate: 'owner', decision: 'allow' } })).status).toBe(200);
  };
  expect(await run(p, {}, address(), { sleep })).toBe(0);
  expect(printed.pop()).toContain('code=dbac_');
  await expect(run(p, { wait: '1' }, address(), { sleep: async () => {} })).rejects.toMatchObject({ code: 'approval_timeout' });
});

it('takes only a sign-in address of this server', async () => {
  for (const where of [null, 'nonsense', address().replace(ORIGIN, 'https://evil.example'), `${ORIGIN}/app.html`, `${ORIGIN}/oauth/authorize`]) await expect(run({ origin: ORIGIN }, {}, where)).rejects.toThrow(/Usage/);
});
