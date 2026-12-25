import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DBA } from './dba.js';
import { decodeJws } from '../verify/src/index.js';
import { call, setFunds, testEnv, worker, ORIGIN } from '../../test-utils/env.js';

// enroll() names the account that must approve and keeps no other's credential (todo/right_account.md `^ra-sdk`).
const WANTED = { aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] };
let env; let dba; let sent; let saved;

/** The page: the real Worker answers it, and `approver` approves whatever it asks for (null: nobody). */
function page(approver, { answer = result => result } = {}) {
  vi.stubGlobal('location', { href: 'https://portal.example/', origin: 'https://portal.example', host: 'portal.example' });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('fetch', async (input, init) => {
    if (String(input).includes('/api/')) sent.push(new URL(input).pathname);
    const response = await worker.fetch(new Request(input, init), env);
    if (init?.method !== 'POST' || input !== `${ORIGIN}/api/v1/enrollments`) return answer(response);
    const started = await response.json();
    if (approver) sent.approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: approver, body: { request: started.request } });
    return Response.json({ ...started, interval: 0.001 });
  });
}

beforeEach(async () => {
  env = await testEnv(); sent = []; saved = [];
  for (const who of ['alice', 'bob']) await setFunds(env, who, 1_000_000);
  dba = new DBA({ origin: ORIGIN });
  dba.save = async () => { saved.push(dba.state.credential); };
});
afterEach(() => vi.unstubAllGlobals());

describe('the browser SDK enrolls with the account asked for, or none', () => {
  it('sends the account, and keeps the credential it approves', async () => {
    page('alice');
    await dba.enroll({ ...WANTED, account: 'alice' }, { popup: false });
    expect(dba.payload.acct).toBe('alice');
  });

  it('the server refuses another account\'s approval, and nothing is stored', async () => {
    page('bob');
    const enrolling = dba.enroll({ ...WANTED, account: 'alice' }, { popup: false, timeoutMs: 200 });
    await expect(enrolling).rejects.toMatchObject({ code: 'expired' });
    expect(sent.approved).toMatchObject({ status: 409, body: { code: 'account_mismatch' } });
    expect(dba.credential).toBeNull();
    expect(saved.filter(Boolean)).toEqual([]);
  });

  it('refuses a credential of another account even if a server hands it over', async () => {
    page('bob');
    // As if the server had not known the name: the request is sent without it.
    const sign = dba.enrollmentRequest.bind(dba);
    dba.enrollmentRequest = ({ account: _dropped, ...request }) => sign(request);
    await expect(dba.enroll({ ...WANTED, account: 'alice' }, { popup: false })).rejects.toMatchObject({ code: 'account_mismatch', account: 'bob', expected_account: 'alice' });
    expect(dba.credential).toBeNull();
    expect(saved.filter(Boolean)).toEqual([]);
  });

  it('owner_of names the account that owns a registered site', async () => {
    page('alice', { answer: response => (sent.at(-1) === '/api/v1/audiences/portal.example' ? Response.json({ name: 'portal.example', owner: 'alice' }) : response) });
    await dba.enroll({ ...WANTED, owner_of: 'Portal.example' }, { popup: false });
    expect(dba.payload.acct).toBe('alice');
    page('alice', { answer: response => (sent.at(-1) === '/api/v1/audiences/hashbin.org' ? Response.json({ name: 'hashbin.org' }) : response) });
    await expect(dba.enroll({ ...WANTED, owner_of: 'hashbin.org' }, { popup: false })).rejects.toMatchObject({ code: 'unknown_owner' });
    await expect(dba.enroll({ ...WANTED, owner_of: 'nobody.example' }, { popup: false })).rejects.toMatchObject({ code: 'unknown_audience' });
  });

  it('refuses what it does not know, or cannot keep to, before a key is made or anything is sent', async () => {
    page(null);
    const refused = async (request, options) => expect(dba.enroll({ ...WANTED, ...request }, { popup: false, ...options })).rejects.toMatchObject({ code: 'invalid_request' });
    await refused({ requested_account: 'alice' });
    await refused({}, { account: 'alice' });
    await refused({ account: '' }); await refused({ account: 'a b' }); await refused({ account: null }); await refused({ owner_of: '' });
    await refused({ account: 'alice', owner_of: 'hashbin.org' });
    await refused({ account: 'alice' }, { enrollmentToken: 'dbae_x' });
    expect(sent).toEqual([]);
    expect(dba.state).toBeNull();
    expect(decodeJws(await dba.enrollmentRequest(WANTED)).payload).not.toHaveProperty('requested_account');
  });
});
