// Who may issue credentials naming a site (todo/device_principals.md DP1): any account for its own
// devices (the default), only the site's owner, or the owner and listed accounts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testEnv, call, enroll, newDevice } from '../test-utils/env.js';
import { createProof, inspectCredential } from '../packages/verify/src/credential.js';
import { sha256b64u } from '../packages/verify/src/jose.js';

const SITE = 'portal.example';
const CATALOG = [{ action: 'portal:sign-in', description: 'Sign in' }, { action: 'portal:login:request', description: 'Ask that a device be let in' }];
const GRANTS = [{ actions: ['portal:sign-in'] }];

async function setup(grantable_by) {
  const env = await testEnv({ DOMAIN_FETCH: async () => Response.json({ account: 'alice' }) });
  for (const who of ['alice', 'bob', 'carol']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 5000000 } });
  const registered = await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body: { name: SITE, namespace: 'portal', catalog: CATALOG, redirect_uris: [`https://${SITE}/callback`], ...(grantable_by === undefined ? {} : { grantable_by }) } });
  expect(registered.status).toBe(200);
  return env;
}

/** POST /api/v1/credentials as `who`, for a new device. */
async function issueOwn(env, who) {
  const device = await newDevice();
  return { device, response: await call(env, 'POST', '/api/v1/credentials', { auth: who, body: { public_jwk: device.publicJwk, aud: [SITE], grants: GRANTS } }) };
}

describe('grantable_by', () => {
  afterEach(() => vi.useRealTimers());

  it('lets any account grant its own devices by default, as before', async () => {
    const env = await setup();
    expect((await call(env, 'GET', `/api/v1/audiences/${SITE}`)).body.grantable_by).toBeUndefined();
    expect((await issueOwn(env, 'bob')).response.status).toBe(200);
  });

  it('with "owner", refuses other accounts before charging, and the owner issues to their devices', async () => {
    const env = await setup('owner');
    expect((await call(env, 'GET', `/api/v1/audiences/${SITE}`)).body).toMatchObject({ owner: 'alice', grantable_by: 'owner' });
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'bob' })).body.balance_microdollars;
    const refused = (await issueOwn(env, 'bob')).response;
    expect(refused).toMatchObject({ status: 403, body: { code: 'grantor_not_accepted', audience: SITE } });
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'bob' })).body.balance_microdollars).toBe(before);
    // Naming the site at all is refused, not only its actions.
    const other = await newDevice();
    expect((await call(env, 'POST', '/api/v1/credentials', { auth: 'bob', body: { public_jwk: other.publicJwk, aud: [SITE, 'hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] } })).body.code).toBe('grantor_not_accepted');
    expect((await call(env, 'POST', '/api/v1/enrollment-tokens', { auth: 'bob', body: { aud: [SITE], grants: GRANTS } })).body.code).toBe('grantor_not_accepted');
    // Bob's laptop asks, and Alice approves it: the credential is hers to issue, to his device.
    const laptop = await newDevice();
    const { approve } = await enroll(env, 'alice', laptop, { aud: [SITE], grants: GRANTS, name: "Bob's laptop" });
    expect(approve.status).toBe(200);
    expect(inspectCredential(approve.body.credential).payload).toMatchObject({ acct: 'alice', aud: [SITE] });
    // Bob approving his own laptop's request is refused.
    expect((await enroll(env, 'bob', await newDevice(), { aud: [SITE], grants: GRANTS })).approve.body.code).toBe('grantor_not_accepted');
  });

  it('with a list, accepts the owner and the listed accounts only', async () => {
    const env = await setup(['bob']);
    expect((await issueOwn(env, 'alice')).response.status).toBe(200);
    expect((await issueOwn(env, 'bob')).response.status).toBe(200);
    expect((await issueOwn(env, 'carol')).response.body.code).toBe('grantor_not_accepted');
  });

  it('says before a decision which accounts can approve, and refuses for the same reason', async () => {
    const ask = async (env, asked) => {
      const { body: { request } } = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await (await newDevice()).enrollRequest({ aud: [SITE, 'hashbin.org'], grants: GRANTS, ...asked }) } });
      const describe = (await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request } })).body;
      const as = async who => {
        const ready = (await call(env, 'POST', '/api/v1/enrollments/readiness', { auth: who, body: { request } })).body;
        const approved = ready.ready ? null : (await call(env, 'POST', '/api/v1/enrollments/approve', { auth: who, body: { request } })).body.code;
        return { needs: ready.needs, approved };
      };
      return { accepted: describe.accepted_accounts, as };
    };
    const anyone = await ask(await setup());
    expect(anyone.accepted).toBeUndefined();
    expect((await anyone.as('bob')).needs).toEqual([]);
    const listed = await ask(await setup(['bob']));
    expect(listed.accepted).toEqual(['alice', 'bob']);
    expect((await listed.as('bob')).needs).toEqual([]);
    expect(await listed.as('carol')).toEqual({ needs: [{ need: 'grantor', sites: [SITE], accounts: ['alice', 'bob'] }], approved: 'grantor_not_accepted' });
    const owned = await ask(await setup('owner'));
    expect(owned.accepted).toEqual(['alice']);
    expect((await owned.as('alice')).needs).toEqual([]);
  });

  it('refuses values it cannot read', async () => {
    const env = await setup();
    for (const grantable_by of ['nobody', [], ['bad id!'], ['bob', 'bob'], Array.from({ length: 21 }, (_, i) => `acct${i}`), 7]) {
      expect((await call(env, 'PATCH', `/api/v1/audiences/${SITE}`, { auth: 'alice', body: { grantable_by } })).body.code).toBe('invalid_grantable_by');
    }
    expect((await call(env, 'PATCH', `/api/v1/audiences/${SITE}`, { auth: 'bob', body: { grantable_by: 'any' } })).status).toBe(403);
  });

  it('tightening stops credentials already issued: renewal, tokens, online decisions and sign-in', async () => {
    const env = await setup();
    const { device, response } = await issueOwn(env, 'bob');
    const { credential } = response.body;
    const { cid } = inspectCredential(credential).payload;
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['authorize'] } })).body.secret;
    const url = `https://${SITE}/login`;
    const decide = async () => (await call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: SITE, action: 'portal:sign-in' } })).body;
    expect(await decide()).toMatchObject({ allow: true });
    const signIn = async () => (await call(env, 'POST', '/oauth/authorize', { auth: 'bob', body: { client_id: SITE, redirect_uri: `https://${SITE}/callback`, response_type: 'code', code_challenge: await sha256b64u('a-long-enough-verifier-for-this-test-0123456789'), code_challenge_method: 'S256', scope: 'openid', approve: true } })).body;
    expect(new URL((await signIn()).redirect).searchParams.get('code')).toBeTruthy();

    expect((await call(env, 'PATCH', `/api/v1/audiences/${SITE}`, { auth: 'alice', body: { grantable_by: 'owner' } })).body.grantable_by).toBe('owner');
    // Online decisions read the site's record through a one-minute cache, as for its gate policies.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61000 });
    expect(await decide()).toMatchObject({ allow: false, code: 'grantor_not_accepted' });
    const renewPath = `/api/v1/credentials/${cid}/renew`;
    expect((await call(env, 'POST', renewPath, { headers: await device.headers('POST', renewPath, credential), body: {} })).body.code).toBe('grantor_not_accepted');
    expect((await call(env, 'POST', '/api/v1/token', { headers: await device.headers('POST', '/api/v1/token', credential), body: { audience: SITE } })).body.code).toBe('grantor_not_accepted');
    const denied = new URL((await signIn()).redirect);
    expect(denied.searchParams.get('error')).toBe('access_denied');
    expect(denied.searchParams.get('code')).toBeNull();

    // "any" again: the setting is removed and Bob's own devices work again.
    const reopened = (await call(env, 'PATCH', `/api/v1/audiences/${SITE}`, { auth: 'alice', body: { grantable_by: 'any' } })).body;
    expect(reopened.grantable_by ?? null).toBeNull();
    expect((await issueOwn(env, 'bob')).response.status).toBe(200);
  });
});
