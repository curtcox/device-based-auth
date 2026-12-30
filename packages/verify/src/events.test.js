import { it, expect } from 'vitest';
import { generateKeyPair, exportPublicJwk, signJws, verifyEvent, validateEventPayload, EVENT_TYP } from './index.js';

const ISS = 'https://devicebasedauth.org';
async function issuer() {
  const pair = await generateKeyPair(true);
  const jwk = { ...(await exportPublicJwk(pair.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  return { jwks: { keys: [jwk] }, sign: (payload, header = {}) => signJws({ typ: EVENT_TYP, kid: 'k1', ...header }, payload, pair.privateKey) };
}
const now = 1795000000;
const revoked = { iss: ISS, aud: 'hashbin.org', iat: now, jti: 'evt_1', type: 'credentials.revoked', credentials: [{ cid: 'crd_1', jti: 'crd_1.1', exp: now + 3600, revoked_at: now, status: { idx: 7, uri: 'https://status.devicebasedauth.org/v1/lists/0' } }] };

it('verifies a signed revocation event for its audience', async () => {
  const { jwks, sign } = await issuer();
  const { payload } = await verifyEvent(await sign(revoked), { jwks, audience: 'hashbin.org', now });
  expect(payload.credentials[0].status.idx).toBe(7);
});

it('refuses the wrong audience, type, issuer, age, key and shape', async () => {
  const { jwks, sign } = await issuer();
  const other = await issuer();
  const cases = [
    [await sign(revoked), { audience: 'cronly.org' }, 'wrong_audience'],
    [await sign(revoked, { typ: 'dba-device+jwt' }), {}, 'wrong_type'],
    [await sign({ ...revoked, iss: 'https://evil.example' }), {}, 'wrong_issuer'],
    [await sign({ ...revoked, iat: now - 601 }), {}, 'stale_event'],
    [await sign({ ...revoked, iat: now + 120 }), {}, 'stale_event'],
    [await other.sign(revoked), {}, 'invalid_signature'],
    [await sign(revoked, { kid: 'k2' }), {}, 'unknown_kid'],
    [await sign({ ...revoked, credentials: [] }), {}, 'invalid_claims'],
    [await sign({ ...revoked, type: 'credentials.deleted' }), {}, 'invalid_claims'],
    ['not a jws', {}, 'invalid_format']
  ];
  for (const [jws, options, code] of cases) {
    await expect(verifyEvent(jws, { jwks, audience: 'hashbin.org', now, ...options }), code).rejects.toMatchObject({ code });
  }
});

it('describes every problem in a malformed payload', () => {
  expect(validateEventPayload(revoked)).toEqual([]);
  expect(validateEventPayload({ ...revoked, aud: ['hashbin.org'], credentials: [{ cid: 1, status: { idx: -1 } }] })).toHaveLength(4);
  expect(validateEventPayload({ iss: ISS, aud: 'a', iat: now, jti: 'e', type: 'webhook.test' })).toEqual([]);
});

it('verifies site-event consent notices and refuses malformed ones', async () => {
  const { jwks, sign } = await issuer();
  const consent = { iss: ISS, aud: 'cronly.org', iat: now, jti: 'evt_2', type: 'events.consent', account: 'user_alice', types: ['run.failed'], version: 1795000000123 };
  const { payload } = await verifyEvent(await sign(consent), { jwks, audience: 'cronly.org', now });
  expect(payload).toMatchObject({ account: 'user_alice', types: ['run.failed'] });
  expect(validateEventPayload({ ...consent, types: [] })).toEqual([]);
  for (const bad of [{ account: '../x' }, { account: undefined }, { types: 'run.failed' }, { types: ['run.failed', 'run.failed'] }, { types: ['<script>'] }, { types: Array.from({ length: 13 }, (_, i) => `a.b${'c'.repeat(i)}`) }, { version: 0 }, { version: 1.5 }]) {
    expect(validateEventPayload({ ...consent, ...bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
  }
});

it('verifies revoked sign-in session events and refuses malformed ones', async () => {
  const { jwks, sign } = await issuer();
  const ended = { iss: ISS, aud: 'subetha.us', iat: now, jti: 'evt_3', type: 'sessions.revoked', sessions: [{ sid: 'sid_7Q2M9X4K1BZ0R3P5', sub: 'acct_alice', revoked_at: now - 2 }] };
  const { payload } = await verifyEvent(await sign(ended), { jwks, audience: 'subetha.us', now });
  expect(payload.sessions).toEqual([{ sid: 'sid_7Q2M9X4K1BZ0R3P5', sub: 'acct_alice', revoked_at: now - 2 }]);
  for (const bad of [
    { sessions: [] },
    { sessions: Array.from({ length: 101 }, (_, i) => ({ sid: `sid_${i}`, sub: 'acct_alice', revoked_at: now })) },
    { sessions: [{ sid: '../bad', sub: 'acct_alice', revoked_at: now }] },
    { sessions: [{ sid: 'sid_1', sub: '', revoked_at: now }] },
    { sessions: [{ sid: 'sid_1', sub: 'acct_alice', revoked_at: now + 0.5 }] }
  ]) {
    expect(validateEventPayload({ ...ended, ...bad }).length, JSON.stringify(bad)).toBeGreaterThan(0);
  }
});
