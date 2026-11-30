import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, meter, newDevice, ORIGIN } from '../test-utils/env.js';
import { fakeOidcIssuer } from '../test-utils/fakes/oidc-issuer.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { verifyProvenance } from '../packages/verify/src/provenance.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';

// POST /api/v1/provenance (STATUS B17 VX12, spec/provenance.md): a statement signed for the
// publisher's own content, always asserted_by publisher, verified with DBA's JWKS.

const SHA = 'b5bb9d8014a0f9b1d61e21e796d78dccdf1352f23cd32812f4850b878ae4944c';
const commit = { kind: 'github.commit', repository: 'alice/site', repository_id: '123456', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3' };
let env; let key;
const sign = (body, secret = key) => call(env, 'POST', '/api/v1/provenance', { auth: `ApiKey ${secret}`, body });

beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'publisher', scopes: ['provenance:sign'] } })).body.secret;
});

describe('provenance statements', () => {
  it('signs a statement that verifies with the issuer\'s keys, at its price and cost', async () => {
    const m = meter(env); m.reset();
    const res = await sign({ site: 'hashbin.org', content: { sha256: SHA, media_type: 'text/html' }, source: commit });
    expect(res.status).toBe(200);
    const counts = m.read();
    expect(counts.doRequests).toBeLessThanOrEqual(OPERATIONS.provenance_sign.doRequests);
    expect(counts.rowWrites).toBeLessThanOrEqual(OPERATIONS.provenance_sign.rowWrites);
    expect(res.body.cost_microdollars).toBe(price('provenance_sign'));
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    const { payload } = await verifyProvenance(res.body.statement, { jwks, issuer: res.body.payload.iss, audience: 'hashbin.org', sha256: SHA });
    expect(payload).toMatchObject({ aud: 'hashbin.org', source: { ...commit, asserted_by: 'publisher' }, content: { sha256: SHA } });
    expect(payload.sub).toBe(res.body.payload.sub);
    expect(payload.jti).toMatch(/^prv_[0-9A-Z]{16}$/);
  });

  it('refuses what it cannot sign, before charging', async () => {
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect((await sign({ site: 'not a site', content: { sha256: SHA }, source: commit })).body.code).toBe('invalid_site');
    expect((await sign({ site: 'hashbin.org', content: { sha256: SHA }, source: { ...commit, asserted_by: 'proxy' } })).body.code).toBe('invalid_provenance');
    const bad = await sign({ site: 'hashbin.org', content: { sha256: 'abc' }, source: { kind: 'dropbox.file' } });
    expect(bad.status).toBe(400);
    expect(bad.body.problems.length).toBeGreaterThanOrEqual(2);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
  });

  it('needs the provenance:sign scope', async () => {
    const other = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'reader', scopes: ['account:read'] } })).body.secret;
    expect((await sign({ site: 'hashbin.org', content: { sha256: SHA }, source: commit }, other)).status).toBe(403);
  });
});

describe('provenance from a GitHub Actions workload credential', () => {
  const policy = { kind: 'github', name: 'publish', match: { repository_id: 712345678, repository_owner_id: 1234567, ref: ['refs/heads/main'] }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], token_lifetime_s: 900 };
  const claims = { aud: ORIGIN, sub: 'repo:acme/site:ref:refs/heads/main', repository_id: '712345678', repository: 'acme/site', repository_owner_id: '1234567', ref: 'refs/heads/main', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3', workflow_ref: 'acme/site/.github/workflows/publish.yml@refs/heads/main', event_name: 'push', run_id: '42', run_attempt: '1', actor_id: '99', runner_environment: 'github-hosted' };
  let runner; let credential;
  const asRunner = async body => call(env, 'POST', '/api/v1/provenance', { body, headers: await runner.headers('POST', '/api/v1/provenance', credential) });

  beforeEach(async () => {
    clearIssuerKeys();
    const actions = await fakeOidcIssuer({ issuer: 'https://token.actions.githubusercontent.com' });
    env.PROVIDER_FETCH = actions.fetcher;
    const created = (await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: policy })).body;
    runner = await newDevice();
    const exchanged = await call(env, 'POST', '/api/v1/workload/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', subject_token: await actions.token(claims), policy: created.id, public_jwk: runner.publicJwk } });
    credential = exchanged.body.credential;
    expect(credential).toBeTruthy();
  });

  it('signs a workload-asserted github.actions statement from the verified claim', async () => {
    const res = await asRunner({ site: 'hashbin.org', content: { sha256: SHA } });
    expect(res.status).toBe(200);
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    const { payload } = await verifyProvenance(res.body.statement, { jwks, issuer: res.body.payload.iss, audience: 'hashbin.org', sha256: SHA });
    expect(payload.sub).toBe('alice');
    expect(payload.source).toEqual({ kind: 'github.actions', asserted_by: 'workload', repository: 'acme/site', repository_id: '712345678', sha: claims.sha, ref: 'refs/heads/main', workflow_ref: claims.workflow_ref, run_id: '42' });
  });

  it('takes no source from the workload and signs only for its own sites', async () => {
    expect((await asRunner({ site: 'hashbin.org', content: { sha256: SHA }, source: commit })).body.code).toBe('invalid_provenance');
    const other = await asRunner({ site: 'cronly.org', content: { sha256: SHA } });
    expect(other.status).toBe(403);
    expect(other.body.code).toBe('wrong_audience');
  });
});
