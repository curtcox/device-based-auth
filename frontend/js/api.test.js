// @vitest-environment jsdom
// How pages call the API: what each request carries, and what a 401 means.
import { afterEach, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, openPage, refuse } from '../../test-utils/page.js';

afterEach(closePage);

const CONFIG = { audience: 'devicebasedauth.org', local: true };
const WHOAMI = 'GET /api/v1/whoami';
const signedInDevice = does => fakeDevice({ payload: { aud: ['devicebasedauth.org'] }, actions: ['dba:session'], ...does });

/** A signed-in page: with a device unless `dashboard` is null, in which case as a local account. */
async function start(answers, { dashboard = signedInDevice(), local, more } = {}) {
  const { server } = openPage({ answers: { 'GET /api/public/config': CONFIG, ...answers }, devices: { ...(dashboard ? { dashboard } : {}), ...more } });
  if (local) localStorage.setItem('dba-local-user', local);
  const auth = await import('./auth.js');
  await auth.initAuth();
  return { server, dashboard, auth, ...await import('./api.js') };
}

it('proves each request with the device, for its own method and address', async () => {
  const { api, server } = await start({ 'GET /api/v1/credentials': { items: [] } });
  await api('/api/v1/credentials?status=active');
  const [{ headers, query }] = server.sent('GET /api/v1/credentials');
  expect(query).toBe('?status=active');
  expect(headers).toMatchObject({ Authorization: 'DPoP held', DPoP: 'GET https://devicebasedauth.org/api/v1/credentials?status=active' });
  expect(headers).not.toHaveProperty('Idempotency-Key');
});

it('sends no sign-in with a call that needs none', async () => {
  const { api, server } = await start({ 'POST /api/v1/rtt': { nonce: 'n' } });
  await api('/api/v1/rtt', { method: 'POST', body: { key: 'k' }, auth: false });
  const [{ headers, body }] = server.sent('POST /api/v1/rtt');
  expect(headers).not.toHaveProperty('Authorization');
  expect(headers).not.toHaveProperty('DPoP');
  expect(body).toEqual({ key: 'k' });
});

it('sends a change again under the same key when asked for a nonce, so it is charged once', async () => {
  const nonceChallenge = vi.fn(async (url, response) => response.status === 401);
  let asked = 0;
  const { api, server, dashboard } = await start({ 'POST /api/v1/account': () => (++asked < 3 ? refuse(401, 'use_dpop_nonce') : { account: 'acct_a' }) }, { dashboard: signedInDevice({ nonceChallenge }) });
  await expect(api('/api/v1/account', { method: 'POST' })).resolves.toEqual({ account: 'acct_a' });
  const keys = server.sent('POST /api/v1/account').map(call => call.headers['Idempotency-Key']);
  expect(keys).toHaveLength(3);
  expect(new Set(keys).size).toBe(1);
  expect(dashboard.forget).not.toHaveBeenCalled();
});

it('gives up on endless nonces without signing the browser out', async () => {
  const { api, server, dashboard, auth } = await start({ [WHOAMI]: refuse(401, 'use_dpop_nonce') });
  await expect(api('/api/v1/whoami')).rejects.toMatchObject({ code: 'use_dpop_nonce', status: 401 });
  expect(server.sent(WHOAMI)).toHaveLength(6);
  expect(dashboard.forget).not.toHaveBeenCalled();
  expect(auth.authMode()).toBe('device');
});

it('forgets a revoked device, and says that the sign-in ended', async () => {
  const { api, server, dashboard, auth } = await start({ [WHOAMI]: refuse(401, 'credential_revoked') });
  await expect(api('/api/v1/whoami')).rejects.toMatchObject({ code: 'credential_revoked', signInEnded: true });
  expect(dashboard.forget).toHaveBeenCalledOnce();
  expect(auth.authMode()).toBeNull();
  expect(server.sent(WHOAMI)).toHaveLength(1);
});

it('falls back to another sign-in of the same account once a device is revoked', async () => {
  const { api, server, auth } = await start({ [WHOAMI]: ({ headers }) => (headers.DPoP ? refuse(401, 'credential_revoked') : { account: 'dev' }) }, { local: 'dev', dashboard: signedInDevice({ payload: { acct: 'dev', aud: ['devicebasedauth.org'] } }) });
  await expect(api('/api/v1/whoami')).resolves.toEqual({ account: 'dev' });
  expect(auth.authMode()).toBe('local');
  expect(server.sent(WHOAMI)[1].headers.Authorization).toMatch(/^LocalDev dev /);
});

it('never goes on as another account when the device of this one is revoked', async () => {
  const other = signedInDevice({ payload: { acct: 'acct_other', aud: ['devicebasedauth.org'] } });
  const { api, server, auth } = await start({ [WHOAMI]: refuse(401, 'credential_revoked') }, { local: 'dev', more: { 'dashboard:acct_other': other } });
  await expect(api('/api/v1/whoami')).rejects.toMatchObject({ code: 'credential_revoked', signInEnded: true });
  expect(server.sent(WHOAMI)).toHaveLength(1);
  expect(auth.authMode()).toBeNull();
  expect(other.forget).not.toHaveBeenCalled();
});

it('turns every refusal into an error a page can show', async () => {
  const { api } = await start({
    'GET /api/v1/account': refuse(402, 'insufficient_balance', { needed_microdollars: 5 }),
    'GET /api/v1/gates': () => new Response('<h1>Bad gateway</h1>', { status: 502 }),
    'GET /api/v1/joined': () => new Response('', { status: 500 })
  });
  await expect(api('/api/v1/account')).rejects.toMatchObject({ name: 'ApiError', message: 'Refused: insufficient_balance', code: 'insufficient_balance', status: 402, details: { needed_microdollars: 5 } });
  await expect(api('/api/v1/gates')).rejects.toMatchObject({ message: '<h1>Bad gateway</h1>', status: 502 });
  await expect(api('/api/v1/joined')).rejects.toMatchObject({ message: 'HTTP 500', code: 'http_error', status: 500 });
});
