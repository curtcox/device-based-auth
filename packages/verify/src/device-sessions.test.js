import { describe, expect, it } from 'vitest';
import { createDeviceSessions } from './device-sessions.js';
import { VerificationError } from './credential.js';

const jkt = 'A'.repeat(43); const status = { status_list: { idx: 1, uri: 'u' } };
const credential = { cnf: { jkt }, acct: 'acct_1', cid: 'crd_1', exp: 5000, status };
/** A verifier that answers as told; the verifier's own tests cover the checks behind it. */
function sessions({ result = {}, revoked = async () => false, at = 1000, ...options } = {}) {
  const asked = []; let now = at;
  const verifier = { verifyRequest: async (request, check) => { asked.push(check); return { allow: true, credential, ...result }; }, isRevoked: revoked };
  return { asked, later: t => { now = t; }, ...createDeviceSessions({ verifier, namespace: 'portal', now: () => now, ...options }) };
}

describe('device sessions', () => {
  it('start for a device whose grants allow sign-in, named by its key id', async () => {
    const s = sessions();
    expect(await s.start('request')).toEqual({ ok: true, session: { user: `dk_${jkt}`, account: 'acct_1', credential_id: 'crd_1', status, started_at: 1000, expires_at: 5000 } });
    expect(s.asked).toEqual([{ action: 'portal:sign-in' }]);
    expect((await sessions({ maxAgeSeconds: 60 }).start('request')).session.expires_at).toBe(1060);
  });

  it('do not start otherwise', async () => {
    expect(await sessions({ result: { allow: false, status: 403, code: 'forbidden', reasons: [['action_not_granted']] } }).start('r')).toMatchObject({ ok: false, status: 403, code: 'forbidden' });
    expect(await sessions({ result: { credential: { ...credential, cnf: undefined } } }).start('r')).toMatchObject({ ok: false, code: 'device_required' });
  });

  it('end when they expire or the credential is revoked, and say when that is unknown', async () => {
    let answer = false;
    const s = sessions({ revoked: async session => { expect(session.status).toBe(status); if (answer instanceof Error) throw answer; return answer; } });
    const { session } = await s.start('r'); const stored = JSON.parse(JSON.stringify(session));
    const check = () => s.check({ ...stored, status });
    expect(await check()).toEqual({ ok: true, user: `dk_${jkt}`, account: 'acct_1' });
    answer = true; expect(await check()).toMatchObject({ ok: false, status: 401, code: 'revoked' });
    answer = new VerificationError('status_unavailable', 'x'); expect(await check()).toMatchObject({ ok: false, status: 503, code: 'status_unavailable' });
    s.later(5000); expect(await check()).toMatchObject({ ok: false, code: 'session_expired' });
    expect((await s.check(undefined)).code).toBe('session_expired');
  });
});
