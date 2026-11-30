import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, worker, ORIGIN } from '../test-utils/env.js';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { inspectCredential, createVerifier, isWorkload } from '../packages/verify/src/index.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { price } from './utils/pricing.js';

// STATUS B17 VX5 (todo/vendor_integrations.md §4, todo/github_integration.md §7): workload trust
// policies and the one exchange endpoint, with the `github` and `google` issuer kinds, and the
// abuse cases the exchange must refuse.

let env; let actions; let google; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  clearIssuerKeys();
  env = await testEnv();
  actions = await fakeOidcIssuer({ issuer: 'https://token.actions.githubusercontent.com' });
  google = await fakeOidcIssuer({ issuer: 'https://accounts.google.com', jwksPath: '/oauth2/v3/certs' });
  env.PROVIDER_FETCH = combineFetchers(actions.fetcher, google.fetcher);
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const githubPolicy = {
  kind: 'github', name: 'site release',
  match: { repository_id: 712345678, repository_owner_id: 1234567, ref: ['refs/heads/main', 'refs/tags/v*'], workflow_ref: '.github/workflows/release.yml' },
  aud: ['hashbin.org', 'subetha.us'],
  grants: [{ actions: ['hashbin:content:write'] }, { actions: ['subetha:publish'], resources: ['@alice/releases'] }],
  token_lifetime_s: 900
};
const runClaims = (over = {}) => ({ aud: ORIGIN, sub: 'repo:acme/site:ref:refs/heads/main', repository_id: '712345678', repository: 'acme/site', repository_owner_id: '1234567', ref: 'refs/heads/main', sha: 'abc123', workflow_ref: 'acme/site/.github/workflows/release.yml@refs/heads/main', event_name: 'push', run_id: '42', run_attempt: '1', actor_id: '99', runner_environment: 'github-hosted', ...over });
const addPolicy = (body = githubPolicy, auth = 'alice') => call(env, 'POST', '/api/v1/workload/trust-policies', { auth, body });

async function exchange(policy, subjectToken, device) {
  return call(env, 'POST', '/api/v1/workload/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', subject_token: subjectToken, policy, public_jwk: device.publicJwk } });
}

describe('workload trust policies', () => {
  it('a GitHub Actions run exchanges its OIDC token for a workload credential bound to its own key', async () => {
    const created = await addPolicy();
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ kind: 'github', match: { repository_id: '712345678', repository_owner_id: '1234567' }, cost_microdollars: price('trust_change') });
    const runner = await newDevice();
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const result = await exchange(created.body.id, await actions.token(runClaims()), runner);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ token_type: 'DPoP', policy: created.body.id, cost_microdollars: price('workload_exchange') });
    expect(result.body).not.toHaveProperty('balance_microdollars');
    const { payload } = inspectCredential(result.body.credential);
    expect(payload).toMatchObject({ acct: 'alice', aud: ['hashbin.org', 'subetha.us'], cnf: { jkt: runner.jkt }, device: { kind: 'workload', name: 'GitHub Actions acme/site run 42' }, wl: { policy: created.body.id, github: { repository_id: '712345678', sha: 'abc123', run_id: '42' } } });
    expect(payload.exp - payload.iat).toBe(900);
    expect(payload.grants).toEqual(githubPolicy.grants);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - price('workload_exchange'));
    const listed = (await call(env, 'GET', '/api/v1/workload/trust-policies', { auth: 'alice' })).body.items;
    expect(listed[0]).toMatchObject({ id: created.body.id, uses: 1 });
  });

  it('matches tags by trailing wildcard and accepts an ES256 issuer key too', async () => {
    const policy = (await addPolicy()).body;
    const r = await exchange(policy.id, await actions.token(runClaims({ ref: 'refs/tags/v1.2.0' }), { alg: 'ES256' }), await newDevice());
    expect(r.status).toBe(200);
  });

  const refusals = [
    ['a renamed or transferred repository (ids differ)', runClaims({ repository_id: '1' }), 403, 'policy_mismatch'],
    ['another owner', runClaims({ repository_owner_id: '2' }), 403, 'policy_mismatch'],
    ['a branch not listed', runClaims({ ref: 'refs/heads/feature' }), 403, 'policy_mismatch'],
    ['another workflow file', runClaims({ workflow_ref: 'acme/site/.github/workflows/other.yml@refs/heads/main' }), 403, 'policy_mismatch'],
    ['a pull request from a fork', runClaims({ event_name: 'pull_request_target' }), 403, 'policy_mismatch'],
    ['a token for another audience', runClaims({ aud: 'https://example.com' }), 400, 'invalid_grant'],
    ['an expired token', runClaims({ exp: Math.floor(realNow() / 1000) - 600 }), 400, 'invalid_grant']
  ];
  for (const [name, claims, status, code] of refusals) it(`refuses ${name}`, async () => {
    const policy = (await addPolicy()).body;
    const r = await exchange(policy.id, await actions.token(claims), await newDevice());
    expect(r).toMatchObject({ status, body: { code } });
  });

  it('refuses a replayed token, another issuer, a forged signature and a deleted policy', async () => {
    const policy = (await addPolicy()).body;
    const jwt = await actions.token(runClaims());
    expect((await exchange(policy.id, jwt, await newDevice())).status).toBe(200);
    expect((await exchange(policy.id, jwt, await newDevice())).body.code).toBe('token_replayed');
    const imposter = await fakeOidcIssuer({ issuer: 'https://token.actions.githubusercontent.com' });
    expect((await exchange(policy.id, await imposter.token(runClaims()), await newDevice())).body.code).toBe('invalid_grant');
    expect((await exchange(policy.id, await google.token(runClaims()), await newDevice())).body.code).toBe('invalid_grant');
    expect((await call(env, 'DELETE', `/api/v1/workload/trust-policies/${policy.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect((await exchange(policy.id, await actions.token(runClaims()), await newDevice())).body.code).toBe('unknown_policy');
  });

  it('refuses before any work when the owner cannot pay', async () => {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'dave', body: { amount_microdollars: price('trust_change') } });
    const policy = (await addPolicy(githubPolicy, 'dave')).body;
    expect(await exchange(policy.id, await actions.token(runClaims()), await newDevice())).toMatchObject({ status: 402, body: { code: 'insufficient_balance' } });
  });

  it('validates policies: ids not names, read-only pull requests, no dba: actions, issuable grants', async () => {
    const bad = async (patch, code = 'invalid_policy') => expect((await addPolicy({ ...githubPolicy, ...patch })).body.code).toBe(code);
    await bad({ match: { ...githubPolicy.match, repository_id: 'acme/site' } });
    await bad({ match: { ...githubPolicy.match, ref: ['refs/heads/*/x'] } });
    await bad({ match: { ...githubPolicy.match, event_name: ['pull_request'] } });
    await bad({ aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:read'] }] });
    await bad({ grants: [{ actions: ['hashbin:nope'] }] }, 'invalid_grants');
    await bad({ token_lifetime_s: 7200 });
    await bad({ kind: 'gitlab' });
    const readOnly = await addPolicy({ ...githubPolicy, match: { ...githubPolicy.match, event_name: ['pull_request'] }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:uploads:read'] }] });
    expect(readOnly.status).toBe(200);
    expect((await exchange(readOnly.body.id, await actions.token(runClaims({ event_name: 'pull_request' })), await newDevice())).status).toBe(200);
  });

  it('a Google service account exchanges an ID token, matched by unique id', async () => {
    const policy = (await addPolicy({ kind: 'google', name: 'Cloud Run job', match: { service_account_id: '104857600000000000001', email: 'nightly-job@my-project.iam.gserviceaccount.com' }, aud: ['cronly.org'], grants: [{ actions: ['cronly:run'] }] })).body;
    const ok = await exchange(policy.id, await google.token({ aud: ORIGIN, sub: '104857600000000000001', email: 'nightly-job@my-project.iam.gserviceaccount.com', email_verified: true }), await newDevice());
    expect(ok.status).toBe(200);
    expect(inspectCredential(ok.body.credential).payload.wl).toMatchObject({ google: { sub: '104857600000000000001' } });
    const other = await exchange(policy.id, await google.token({ aud: ORIGIN, sub: '104857600000000000002', email: 'nightly-job@my-project.iam.gserviceaccount.com' }), await newDevice());
    expect(other.body.code).toBe('policy_mismatch');
  });

  it('the bearer form: one audience, five minutes, no key, only where the policy allows it, ended by deleting the policy', async () => {
    const bearerExchange = (policy, subjectToken, audience) => call(env, 'POST', '/api/v1/workload/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', subject_token: subjectToken, policy, requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', ...(audience ? { audience } : {}) } });
    const keyed = (await addPolicy()).body;
    expect(keyed.bearer_allowed).toBe(false);
    expect((await bearerExchange(keyed.id, await actions.token(runClaims()), 'hashbin.org')).body.code).toBe('bearer_not_allowed');
    expect((await addPolicy({ ...githubPolicy, bearer_allowed: 'yes' })).body.code).toBe('invalid_policy');

    const policy = (await addPolicy({ ...githubPolicy, bearer_allowed: true })).body;
    expect(policy.bearer_cid).toMatch(/^crd_/);
    // Two audiences: the request has to name one.
    expect((await bearerExchange(policy.id, await actions.token(runClaims()))).body.code).toBe('invalid_target');
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const r = await bearerExchange(policy.id, await actions.token(runClaims()), 'subetha.us');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ token_type: 'Bearer', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', audience: 'subetha.us', expires_in: 300, cost_microdollars: price('workload_exchange') });
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - price('workload_exchange'));
    const { header, payload } = inspectCredential(r.body.access_token);
    expect(header.typ).toBe('dba-access+jwt');
    expect(payload).toMatchObject({ aud: ['subetha.us'], cid: policy.bearer_cid, grants: [{ actions: ['subetha:publish'], resources: ['@alice/releases'] }], wl: { policy: policy.id, github: { run_id: '42' } } });
    expect(payload.cnf).toBeUndefined();
    const fetcher = (url, init) => worker.fetch(new Request(url, init), env);
    const subetha = () => createVerifier({ issuer: ORIGIN, audience: 'subetha.us', fetch: fetcher });
    const request = new Request('https://subetha.us/v1/publish', { method: 'POST', headers: { Authorization: `Bearer ${r.body.access_token}` } });
    expect(await subetha().verifyRequest(request, { action: 'subetha:publish', resource: '@alice/releases' })).toMatchObject({ allow: true });
    // A site that reserves an action for people refuses workload credentials (credential.md §6c).
    expect(isWorkload(payload)).toBe(true);
    const peopleOnly = createVerifier({ issuer: ORIGIN, audience: 'subetha.us', fetch: fetcher, refuseWorkloads: true });
    expect(await peopleOnly.verifyRequest(request.clone(), { action: 'subetha:publish', resource: '@alice/releases' })).toMatchObject({ allow: false, status: 403, code: 'workload_not_accepted' });
    // Still single-use per subject token.
    const jwt = await actions.token(runClaims({ run_id: '43' }));
    expect((await bearerExchange(policy.id, jwt, 'hashbin.org')).status).toBe(200);
    expect((await bearerExchange(policy.id, jwt, 'hashbin.org')).body.code).toBe('token_replayed');

    expect((await call(env, 'DELETE', `/api/v1/workload/trust-policies/${policy.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect((await call(env, 'GET', `/api/v1/credentials/${policy.bearer_cid}`, { auth: 'alice' })).body.state).toBe('revoked');
    // Sites see the record's status bit once their cached status list expires.
  });

  it('a bearer policy whose record was revoked under Credentials stops issuing', async () => {
    const policy = (await addPolicy({ ...githubPolicy, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], bearer_allowed: true })).body;
    expect((await call(env, 'DELETE', `/api/v1/credentials/${policy.bearer_cid}`, { auth: 'alice' })).status).toBe(200);
    const r = await call(env, 'POST', '/api/v1/workload/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', subject_token: await actions.token(runClaims()), policy: policy.id, requested_token_type: 'urn:ietf:params:oauth:token-type:access_token' } });
    expect(r.body.code).toBe('bearer_revoked');
  });

  it('keeps policies to their account and needs settled prices outside local mode', async () => {
    const policy = (await addPolicy()).body;
    expect((await call(env, 'GET', `/api/v1/workload/trust-policies/${policy.id}`, { auth: 'bob' })).status).toBe(404);
    expect((await call(env, 'DELETE', `/api/v1/workload/trust-policies/${policy.id}`, { auth: 'bob' })).status).toBe(404);
    env.PROVIDER_FLAGS = '{"d37_prices":false}';
    expect((await exchange(policy.id, await actions.token(runClaims()), await newDevice())).body.code).toBe('prices_pending');
  });
});
