import { afterEach, expect, it, vi } from 'vitest';
import { DBA } from './dba.js';
import { testEnv, call, worker, ORIGIN } from '../../test-utils/env.js';

const HOURS = 3600000;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([undefined, 96 * HOURS])('uses the selected browser enrollment window %s on the real Worker', async timeoutMs => {
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const env = await testEnv();
  vi.stubGlobal('location', new URL('https://tally.devicebasedauth.org/'));
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  let started;
  vi.stubGlobal('fetch', async (input, init) => {
    const response = await worker.fetch(new Request(input, init), env);
    if (init?.method === 'POST' && input === `${ORIGIN}/api/v1/enrollments`) {
      started = await response.json();
      return Response.json({ ...started, interval: 0.001 }, { status: response.status });
    }
    return response;
  });
  const dba = new DBA({ origin: ORIGIN });
  dba.save = async () => {};
  let showApproval;
  const shown = new Promise(resolve => { showApproval = resolve; });
  const enrolling = dba.enroll({ aud: ['tally.devicebasedauth.org'], grants: [{ actions: ['tally:statement:read'] }], lifetime_seconds: 7 * 86400 },
    { popup: false, onApprovalUrl: showApproval, ...(timeoutMs ? { timeoutMs } : {}) });
  await shown;
  expect(started.expires_in).toBe(timeoutMs ? 345600 : 900);
  expect(dba.state.privateKey.extractable).toBe(false);
  if (timeoutMs) now += 95 * HOURS;
  const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: started.request } });
  expect(approved.status).toBe(200);
  expect(await enrolling).toBe(approved.body.credential);
  expect(dba.payload.acct).toBe('alice');
});

it('refuses over-96-hour enrollment before creating a key or sending a request', async () => {
  const dba = new DBA();
  const key = vi.spyOn(dba, 'key');
  await expect(dba.enroll({}, { timeoutMs: 96 * HOURS + 1 })).rejects.toMatchObject({ code: 'invalid_timeout' });
  expect(key).not.toHaveBeenCalled();
});

it.each([undefined, 96 * HOURS])('forwards browser confirmation preference %s', async timeoutMs => {
  const dba = new DBA();
  dba.state = { credential: Buffer.from('{}').toString('base64url') + '.' + Buffer.from(JSON.stringify({ cid: 'crd_test' })).toString('base64url') + '.c2ln' };
  dba.api = vi.fn(async () => ({ status: 'confirmed', confirmation: 'test-confirmation' }));
  dba.save = async () => {};
  await dba.confirm(timeoutMs ? { timeoutMs } : {});
  expect(dba.api).toHaveBeenCalledWith('/api/v1/credentials/crd_test/confirm', expect.objectContaining({ body: { approval_timeout_seconds: timeoutMs ? 345600 : 900 } }));
});
