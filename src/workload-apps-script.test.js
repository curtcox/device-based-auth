import { beforeEach, describe, expect, it } from 'vitest';
import { call, meter, newDevice, ORIGIN, testEnv, worker } from '../test-utils/env.js';
import { combineFetchers, fakeOidcIssuer } from '../test-utils/fakes/oidc-issuer.js';
import { createVerifier, inspectCredential } from '../packages/verify/src/index.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';

const CLIENT = '123456789012-abcdefghijklmnop.apps.googleusercontent.com';
const SUBJECT = '104857600000000000001';
const policyInput = (match = { apps_script_client_id: CLIENT, subject: SUBJECT }) => ({
  kind: 'google', name: 'Script notifications', match, aud: ['subetha.us'],
  grants: [{ actions: ['subetha:publish'], resources: ['@alice/script'] }], bearer_allowed: true
});
let env; let google;
beforeEach(async () => {
  clearIssuerKeys();
  env = await testEnv();
  google = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
  env.PROVIDER_FETCH = combineFetchers(google.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
const add = input => call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: input ?? policyInput() });
// lifetime 3600 is the exchange's maximum, so a token pinned to an `iat` must sign at that time
// too (`now`): signing a second later would make exp − iat 3601 and the token would be refused.
const token = (claims = {}, options = {}) => google.token({ aud: CLIENT, azp: CLIENT, sub: SUBJECT, jti: undefined, ...claims }, { lifetime: 3600, ...options });
const exchange = (policy, subjectToken, extra = {}) => call(env, 'POST', '/api/v1/workload/token', { body: {
  grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
  subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
  requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', policy, subject_token: subjectToken, ...extra
} });

describe('Apps Script workload trust (B17 VX5, B16 GO9)', () => {
  it('exchanges the pinned script and effective user for a five-minute revocable bearer token, within the existing price', async () => {
    const policy = (await add()).body;
    expect(policy).toMatchObject({ match: policyInput().match, cost_microdollars: price('trust_change') });
    const counts = meter(env);
    const jwt = await token();
    const result = await exchange(policy.id, jwt);
    expect(result).toMatchObject({ status: 200, body: { token_type: 'Bearer', expires_in: 300, cost_microdollars: price('workload_exchange') } });
    const got = counts.read();
    expect(got.doRequests).toBeLessThanOrEqual(OPERATIONS.workload_exchange.doRequests);
    expect(got.rowWrites).toBeLessThanOrEqual(OPERATIONS.workload_exchange.rowWrites);
    const { payload } = inspectCredential(result.body.access_token);
    expect(payload).toMatchObject({ acct: 'alice', aud: ['subetha.us'], cid: policy.bearer_cid, grants: policyInput().grants,
      wl: { policy: policy.id, google: { sub: SUBJECT, apps_script_client_id: CLIENT } } });
    expect(payload.cnf).toBeUndefined();
    const verify = () => createVerifier({ issuer: ORIGIN, audience: 'subetha.us', fetch: (url, init) => worker.fetch(new Request(url, init), env) });
    const request = new Request('https://subetha.us/v1/publish', { method: 'POST', headers: { Authorization: `Bearer ${result.body.access_token}` } });
    expect(await verify().verifyRequest(request, { action: 'subetha:publish', resource: '@alice/script' })).toMatchObject({ allow: true });
    expect((await exchange(policy.id, jwt)).body.code).toBe('token_replayed');
    await call(env, 'DELETE', `/api/v1/workload/trust-policies/${policy.id}`, { auth: 'alice' });
    expect((await call(env, 'GET', `/api/v1/credentials/${policy.bearer_cid}`, { auth: 'alice' })).body.state).toBe('revoked');
    expect((await exchange(policy.id, await token())).body.code).toBe('unknown_policy');
  });

  for (const [label, claims, code] of [
    ['another script', { aud: '987654321098.apps.googleusercontent.com' }, 'invalid_grant'],
    ['DBA as audience', { aud: ORIGIN }, 'invalid_grant'],
    ['another effective user', { sub: '104857600000000000002' }, 'policy_mismatch'],
    ['a different authorized presenter', { azp: '987654321098.apps.googleusercontent.com' }, 'policy_mismatch'],
    ['multiple audiences', { aud: [CLIENT, 'another-client'] }, 'policy_mismatch'],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 120 }, 'invalid_grant']
  ]) it(`refuses ${label} without charging or consuming a valid token`, async () => {
    const policy = (await add()).body;
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect((await exchange(policy.id, await token(claims))).body.code).toBe(code);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
    expect((await exchange(policy.id, await token())).status).toBe(200);
  });

  it('does not collide when different scripts issue jti-less tokens for the same user at the same time', async () => {
    const other = '987654321098.apps.googleusercontent.com';
    const one = (await add()).body;
    const two = (await add(policyInput({ apps_script_client_id: other, subject: SUBJECT }))).body;
    const iat = Math.floor(Date.now() / 1000);
    const first = await token({}, { now: iat });
    expect((await exchange(one.id, first)).status).toBe(200);
    expect((await exchange(two.id, await token({ aud: other, azp: other }, { now: iat }))).status).toBe(200);
    // A second policy for the same script cannot bypass replay protection.
    const duplicate = (await add()).body;
    expect((await exchange(duplicate.id, first)).body.code).toBe('token_replayed');
  });

  it('allows a key-bound credential too, and does not require a redundant azp claim', async () => {
    const policy = (await add({ ...policyInput(), bearer_allowed: false })).body;
    const jwt = await token({ azp: undefined });
    expect((await exchange(policy.id, jwt)).body.code).toBe('bearer_not_allowed');
    const key = await newDevice();
    const result = await exchange(policy.id, jwt, { requested_token_type: undefined, public_jwk: key.publicJwk });
    expect(result.status).toBe(200);
    expect(inspectCredential(result.body.credential).payload.cnf.jkt).toBe(key.jkt);
  });

  it('requires both immutable identifiers and refuses mixed service-account and script policies', async () => {
    for (const match of [
      { apps_script_client_id: CLIENT }, { subject: SUBJECT },
      { apps_script_client_id: 'https://evil.example', subject: SUBJECT },
      { apps_script_client_id: CLIENT, subject: 'alice@example.com' },
      { apps_script_client_id: CLIENT, subject: 123 },
      { ...policyInput().match, service_account_id: SUBJECT },
      { ...policyInput().match, email: 'alice@example.com' }
    ]) expect((await add(policyInput(match))).body.code).toBe('invalid_policy');
  });

  it('checks the feature flag on creation and exchange, leaving service accounts available', async () => {
    const policy = (await add()).body;
    env.ENVIRONMENT = 'production';
    // Production's default is off until a live check. Set local auth back for API tests while
    // using an explicit override to exercise both guarded paths.
    const flags = (await call(env, 'GET', '/api/v1/providers')).body.flags;
    expect(flags.find(f => f.id === 'google_apps_script_workloads').enabled).toBe(false);
    env.ENVIRONMENT = 'local'; env.PROVIDER_FLAGS = '{"google_apps_script_workloads":false}';
    expect((await add()).body.code).toBe('provider_not_available');
    env.PROVIDER_FETCH.calls.length = 0;
    expect((await exchange(policy.id, await token())).body.code).toBe('provider_not_available');
    expect(env.PROVIDER_FETCH.calls).toHaveLength(0);
    expect((await add(policyInput({ service_account_id: SUBJECT }))).status).toBe(200);
    env.PROVIDER_FLAGS = '{"google_apps_script_workloads":true}';
    expect((await exchange(policy.id, await token())).status).toBe(200);
  });
});
