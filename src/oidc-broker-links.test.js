import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, settle, ORIGIN } from '../test-utils/env.js';
import { fakeCloudflareSts, FAKE_CLOUDFLARE_ACCOUNT } from '../test-utils/fakes/cloudflare-sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';
import oidcBroker from './providers/links/oidc-broker.js';

// ^oidc-broker-links: a broker the owner runs (cloudflare-sts) trusts DBA's workload issuer and
// hands out short-lived Cloudflare tokens; DBA holds no Cloudflare secret.

const DAY = 86400000;
const BROKER = 'https://cloudflare-sts-api.example.workers.dev';
let env; let sts; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  sts = fakeCloudflareSts({ broker: BROKER, issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  env.PROVIDER_FETCH = combineFetchers(sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const cloudflare = { provider: 'oidc_broker', name: 'Cloudflare deploys', kinds: ['api'], target: { broker: BROKER, scope: 'deploy' } };
const create = (body, auth = 'alice') => call(env, 'POST', '/api/v1/links', { auth, body });
const verify = id => call(env, 'POST', `/api/v1/links/${id}/verify`, { auth: 'alice' });
const token = (id, operation = 'token') => call(env, 'POST', `/api/v1/links/${id}/token`, { auth: 'alice', body: { operation } });
const admitOnly = link => { sts.admit.push(link.setup.subject); sts.profiles.deploy = [link.setup.subject]; };

describe('OIDC broker links', () => {
  it('trades a workload JWT for a broker token, checked with Cloudflare, with setup the broker can paste', async () => {
    const created = await create(cloudflare);
    expect(created.status).toBe(200);
    const link = created.body;
    expect(link).toMatchObject({ status: 'verifying', operations: ['token'], target: { broker: BROKER, scope: 'deploy', verify: 'cloudflare' }, setup: { issuer: `${ORIGIN}/workload`, subject: `dba:acct:alice:link:${link.id}`, audience: BROKER, alg: 'RS256' } });
    expect(link.setup.snippets.config).toContain(`issuer   = "${ORIGIN}/workload"`);
    expect(link.setup.snippets.config).toContain(`audience = "${BROKER}"`);
    expect(link.setup.snippets.policy).toContain(`context.sub == "${link.setup.subject}"`);
    expect(link.setup.snippets.policy).toContain('Profile::Action::"deploy"');
    // The broker has no provider for DBA yet: it refuses, and the link keeps verifying.
    expect((await verify(link.id)).body).toMatchObject({ verified: false, status: 'verifying', last_error: { code: 'oidc_broker_400' } });
    admitOnly(link);
    const verified = await verify(link.id);
    expect(verified.body).toMatchObject({ verified: true, status: 'live', last_error: null, probe_due_at: t + 7 * DAY });
    expect(sts.verified.at(-1)).toMatchObject({ account: FAKE_CLOUDFLARE_ACCOUNT });
    const request = sts.requests.find(r => r.scope === 'deploy');
    expect(request).toMatchObject({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', requested_token_type: 'urn:ietf:params:oauth:token-type:access_token' });
    expect(request.ttl).toBeUndefined();
    const first = await token(link.id);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ token_type: 'Bearer', provider: 'oidc_broker', operation: 'token', cost_microdollars: price('link_token') });
    expect(first.body.access_token).toMatch(/^cf-sts-token-/);
    expect((await token(link.id, 'deploy')).body.code).toBe('operation_not_allowed');
  });

  it('is refused when the broker admits any subject from DBA (the negative probe)', async () => {
    const link = (await create(cloudflare)).body;
    sts.admit.push('dba:*'); sts.profiles.deploy = ['dba:*'];
    expect((await verify(link.id)).body).toMatchObject({ verified: false, status: 'refused', last_error: { code: 'rule_too_broad' } });
  });

  it('passes when the provider admits widely but the profile names only this link', async () => {
    const link = (await create(cloudflare)).body;
    sts.admit.push('dba:*'); sts.profiles.deploy = [link.setup.subject];
    expect((await verify(link.id)).body.status).toBe('live');
  });

  it('re-probes weekly and stops a link whose profile was widened later', async () => {
    const link = (await create({ ...cloudflare, target: { ...cloudflare.target, ttl: '10m' } })).body;
    admitOnly(link);
    expect((await verify(link.id)).body.status).toBe('live');
    expect(sts.requests.at(-1).ttl).toBe('10m');
    sts.admit.push('dba:*'); sts.profiles.deploy.push('dba:*');
    t += 7 * DAY + 1; await runAlarms(env); await settle(env);
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body).toMatchObject({ status: 'refused', last_error: { code: 'rule_too_broad' } });
  });

  it('skips the Cloudflare check with verify: none, and names profiles with no access token', async () => {
    const plain = (await create({ ...cloudflare, target: { ...cloudflare.target, verify: 'none' } })).body;
    admitOnly(plain);
    const checks = sts.verified.length;
    expect((await verify(plain.id)).body.status).toBe('live');
    expect(sts.verified.length).toBe(checks);
    const bucket = (await create({ ...cloudflare, target: { broker: BROKER, scope: 'uploads' } })).body;
    sts.admit.push(bucket.setup.subject); sts.profiles.uploads = [bucket.setup.subject]; sts.bucketOnly.push('uploads');
    expect((await verify(bucket.id)).body).toMatchObject({ verified: false, last_error: { code: 'oidc_broker_502' } });
  });

  it('validates the broker, its profiles, ttl and verify', async () => {
    const bad = target => create({ ...cloudflare, target: { ...cloudflare.target, ...target } });
    for (const broker of ['http://broker.example.com', 'https://broker.example.com/oauth', 'https://u:p@broker.example.com', 'https://10.0.0.1', 'https://broker.example.com:8443', 'not a url', undefined]) {
      expect((await bad({ broker })).body.code, String(broker)).toBe('invalid_link');
    }
    for (const scope of ['', 'a b c d e f g h i', 'bad"profile', 42]) expect((await bad({ scope })).body.code, String(scope)).toBe('invalid_link');
    for (const ttl of ['0m', '15', '1d', 15]) expect((await bad({ ttl })).body.code, String(ttl)).toBe('invalid_link');
    expect((await bad({ verify: 'aws' })).body.code).toBe('invalid_link');
    expect((await create({ ...cloudflare, kinds: ['vertex'] })).body.code).toBe('invalid_link');
    const ok = (await bad({ broker: `${BROKER}/`, scope: 'deploy  read deploy' })).body;
    expect(ok.target).toMatchObject({ broker: BROKER, scope: 'deploy read' });
  });

  it('takes an http broker on localhost only in local mode', () => {
    const body = { target: { broker: 'http://localhost:8790', scope: 'deploy' } };
    expect(oidcBroker.cleanTarget(body, { ENVIRONMENT: 'local' }).broker).toBe('http://localhost:8790');
    expect(() => oidcBroker.cleanTarget(body, { ENVIRONMENT: 'production' })).toThrow();
  });

  it('stays off where its flag is off (off by default outside local mode)', async () => {
    env.PROVIDER_FLAGS = JSON.stringify({ oidc_broker_links: false });
    expect((await create(cloudflare)).body.code).toBe('provider_disabled');
  });
});
