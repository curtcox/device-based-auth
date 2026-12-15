import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';

// Link-scoped device credentials (task B16 GO11, keyless FCM, todo/google_integration.md §15.4):
// a server such as subetha.us holds a credential for dba:links:token on exactly one link, with a
// monthly spend limit its owner approved, and asks for a vendor token per send batch.

let env; let sts; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  env.PROVIDER_FETCH = combineFetchers(sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const fcm = { provider: 'google', name: 'FCM for my app', kinds: ['fcm'], target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-app' } };

async function liveLink(name) {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { ...fcm, name } })).body;
  sts.rules.push({ provider: 'google', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.verified).toBe(true);
  return link;
}

async function asDevice(device, credential, id) {
  const path = `/api/v1/links/${id}/token`;
  for (let nonce = null, i = 0; ; i++) {
    const answer = await call(env, 'POST', path, { headers: await device.headers('POST', path, credential, nonce), body: { operation: 'fcm' } });
    nonce = answer.headers.get('DPoP-Nonce');
    if (!(answer.status === 401 && nonce && i < 3)) return answer;
  }
}

describe('link-scoped dba:links:token credentials', () => {
  it('hand out tokens only for the named link, within the grant\'s monthly spend limit', async () => {
    const mine = await liveLink('subetha pushes');
    const other = await liveLink('another app');
    const device = await newDevice();
    const limit = 2 * price('link_token') / 1e6;
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:links:token'], resources: [mine.id], limits: { spend_usd_per_month: limit } }] })).approve.body.credential;
    const first = await asDevice(device, credential, mine.id);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ provider: 'google', operation: 'fcm', link: mine.id, cost_microdollars: price('link_token') });
    expect((await asDevice(device, credential, other.id)).body.code).toBe('insufficient_scope');
    expect((await asDevice(device, credential, mine.id)).status).toBe(200);
    expect((await asDevice(device, credential, mine.id)).body).toMatchObject({ code: 'credential_budget_reached', limit_microdollars: 2 * price('link_token') });
    // The owner's own requests are not the credential's.
    expect((await call(env, 'POST', `/api/v1/links/${mine.id}/token`, { auth: 'alice', body: { operation: 'fcm' } })).status).toBe(200);
  });

  it('still lets an unrestricted grant use any link', async () => {
    const link = await liveLink('any');
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:links:token'] }] })).approve.body.credential;
    expect((await asDevice(device, credential, link.id)).status).toBe(200);
  });
});
