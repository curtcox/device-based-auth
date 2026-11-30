import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll } from '../test-utils/env.js';
import { inspectCredential, validateCredentialPayload, describeGrant, subjectClaims, ACCESS_TYP } from '../packages/verify/src/index.js';

// STATUS B17 VX7: `require.subject` (spec/credential.md §3b). A credential carries the owner's
// linked identity as `sub_<provider>` exactly when a grant asks, filled from the account's linked
// identities at issuance; unlinking the identity revokes it.

let env;
beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

const GH = { provider: 'github', subject: '583231', display: { login: 'octocat' } };
const ASKING = { actions: ['hashbin:content:write'], require: { subject: ['github'] } };
const link = (identity = GH) => call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: identity });
async function issue(grants, aud = ['hashbin.org']) {
  const d = await newDevice();
  const r = await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: d.publicJwk, aud, grants } });
  return { ...r, device: d };
}

describe('subject claims (VX7 require.subject)', () => {
  it('needs exactly one linked identity at the provider', async () => {
    const none = await issue([ASKING]);
    expect(none.status).toBe(409);
    expect(none.body).toMatchObject({ code: 'identity_not_linked', provider: 'github' });
    for (const subject of ['11111111-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002']) await link({ provider: 'microsoft', instance: '22222222-0000-0000-0000-000000000000', subject });
    const two = await issue([{ actions: ['hashbin:content:write'], require: { subject: ['microsoft'] } }]);
    expect(two.status).toBe(409);
    expect(two.body.code).toBe('identity_ambiguous');
  });

  it('carries the linked identity only when a grant asks for it', async () => {
    await link();
    const asked = await issue([ASKING]);
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const { payload } = inspectCredential(asked.body.credential);
    expect(payload.sub_github).toEqual({ instance: 'github.com', id: '583231', login: 'octocat' });
    expect(validateCredentialPayload(payload)).toEqual([]);
    expect(subjectClaims(payload)).toEqual({ github: payload.sub_github });
    expect(describeGrant(ASKING)).toContain("showing the site the owner's linked GitHub account");
    const plain = await issue([{ actions: ['hashbin:content:write'] }]);
    expect(inspectCredential(plain.body.credential).payload.sub_github).toBeUndefined();
  });

  it('access tokens keep the claims only for grants that still ask', async () => {
    await link();
    const { body, device, status } = await issue([ASKING, { actions: ['cronly:run'] }], ['hashbin.org', 'cronly.org']);
    expect(status, JSON.stringify(body)).toBe(200);
    const token = async audience => { const r = await call(env, 'POST', '/api/v1/token', { headers: await device.headers('POST', '/api/v1/token', body.credential), body: { audience } }); expect(r.status, JSON.stringify(r.body)).toBe(200); return inspectCredential(r.body.access_token); };
    const hashbin = await token('hashbin.org');
    expect(hashbin.header.typ).toBe(ACCESS_TYP);
    expect(hashbin.payload.sub_github).toMatchObject({ id: '583231' });
    expect((await token('cronly.org')).payload.sub_github).toBeUndefined();
  });

  it('unlinking the identity revokes credentials carrying it', async () => {
    await link();
    const asked = await issue([ASKING]);
    const plain = await issue([{ actions: ['hashbin:content:write'] }]);
    const [identity] = (await call(env, 'GET', '/api/v1/identities', { auth: 'alice' })).body.items;
    const unlinked = await call(env, 'DELETE', `/api/v1/identities/${identity.id}`, { auth: 'alice' });
    expect(unlinked.body.revoked).toEqual([asked.body.cid]);
    const listed = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items;
    expect(listed.find(c => c.cid === asked.body.cid).revoked_at).toBeTruthy();
    expect(listed.find(c => c.cid === plain.body.cid).revoked_at).toBeFalsy();
  });

  it('a delegate cannot add a subject its delegator lacks; workloads never carry one', async () => {
    await link();
    const admin = await newDevice();
    const parentGrants = [{ actions: ['dba:credentials:issue'] }, { actions: ['hashbin:content:write'] }];
    const credential = (await enroll(env, 'alice', admin, { aud: ['devicebasedauth.org', 'hashbin.org'], grants: parentGrants })).approve.body.credential;
    const child = await newDevice();
    const delegated = await call(env, 'POST', '/api/v1/credentials', { headers: await admin.headers('POST', '/api/v1/credentials', credential), body: { public_jwk: child.publicJwk, aud: ['hashbin.org'], grants: [ASKING] } });
    expect(delegated.status).toBe(403);
    expect(delegated.body.code).toBe('not_narrower');
    const policy = await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: { kind: 'github', name: 'ci', match: { repository_id: 712345678, repository_owner_id: 1234567, ref: ['refs/heads/main'] }, aud: ['hashbin.org'], grants: [ASKING] } });
    expect(policy.body.code).toBe('invalid_policy');
  });

  it('refuses a malformed require.subject', async () => {
    const r = await issue([{ actions: ['hashbin:content:write'], require: { subject: ['entra'] } }]);
    expect(r.body.code).toBe('invalid_grants');
  });
});
