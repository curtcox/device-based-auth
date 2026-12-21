// Adding and removing workload trust policies by the owner's approval (todo/owner_requests.md, ^trust-policy-requests).
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, newDevice, setFunds, ORIGIN } from '../test-utils/env.js';
import { fakeOidcIssuer } from '../test-utils/fakes/oidc-issuer.js';
import { deviceOf, ownerOf } from '../test-utils/change-requests.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { price } from './utils/pricing.js';
import { rpc } from './utils/rpc.js';

const PATH = '/api/v1/change-requests';
const POLICIES = '/api/v1/workload/trust-policies';
const POLICY = {
  kind: 'github', name: 'site release',
  match: { repository_id: 712345678, repository_owner_id: 1234567, ref: ['refs/heads/main', 'refs/tags/v*'], environment: 'production', workflow_ref: '.github/workflows/release.yml' },
  aud: ['hashbin.org', 'subetha.us'], grants: [{ actions: ['hashbin:content:write'] }, { actions: ['subetha:publish'], resources: ['@alice/releases'] }]
};
let env; let owner; let approve; let as; let tool; let github;
beforeEach(async () => {
  clearIssuerKeys();
  env = await testEnv(); await setFunds(env, 'alice', 5_000_000);
  github = await fakeOidcIssuer({ issuer: 'https://token.actions.githubusercontent.com' });
  env.PROVIDER_FETCH = github.fetcher;
  ({ owner, approve } = ownerOf(env));
  ({ as, tool } = await deviceOf(env, [{ actions: ['dba:workload:read', 'dba:workload:write'] }]));
});
const ask = (kind, params) => as('POST', PATH, { kind, params });
const policies = async () => (await owner('GET', POLICIES)).body.items;
const exchange = async policy => call(env, 'POST', '/api/v1/workload/token', { body: {
  grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', policy, public_jwk: (await newDevice()).publicJwk,
  subject_token: await github.token({ aud: ORIGIN, sub: 'repo:acme/site', repository_id: '712345678', repository_owner_id: '1234567', ref: 'refs/heads/main', environment: 'production', workflow_ref: 'acme/site/.github/workflows/release.yml@refs/heads/main', event_name: 'push' })
} });

describe('trust_policy_add', () => {
  it('names every condition and grant, and the policy works once approved', async () => {
    expect((await as('POST', POLICIES, POLICY)).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'trust_policy_add' } });
    const asked = await ask('trust_policy_add', POLICY);
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    for (const part of ['“site release”', 'repository 712345678 of owner 1234567', 'https://api.github.com/repositories/712345678', 'refs/heads/main or refs/tags/v*', 'the workflow .github/workflows/release.yml', 'the environment “production”',
      'hashbin.org, subetha.us', '900 seconds', '"hashbin:content:write"', '"@alice/releases"']) expect(asked.body.summary).toContain(part);
    expect(asked.body.summary).not.toContain('bearer');
    expect(await policies()).toEqual([]);
    const done = (await approve(asked.body)).body;
    expect(done).toMatchObject({ status: 'applied', result: { name: 'site release', kind: 'github', cost_microdollars: price('trust_change') } });
    expect(await policies()).toMatchObject([{ id: done.result.policy, aud: POLICY.aud, grants: POLICY.grants, bearer_allowed: false }]);
    expect((await exchange(done.result.policy)).status).toBe(200);
  });

  it('says when bearer tokens are allowed, and drops what it does not understand from what is approved', async () => {
    const asked = await ask('trust_policy_add', { ...POLICY, bearer_allowed: true, match: { ...POLICY.match, repository: 'acme/site' } });
    expect(asked.body.summary).toContain('five-minute bearer tokens, which work for whoever holds them');
    expect(asked.body.params.match).not.toHaveProperty('repository');
    const { result } = (await approve(asked.body)).body;
    expect((await policies())[0]).toMatchObject({ id: result.policy, bearer_allowed: true, bearer_cid: expect.any(String) });
  });

  it('refuses a policy that could not be made, before anyone is asked', async () => {
    const code = async params => (await ask('trust_policy_add', params)).body.code;
    expect(await code({ ...POLICY, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:issue'] }] })).toBe('invalid_policy');
    expect(await code({ ...POLICY, match: { repository: 'acme/site' } })).toBe('invalid_policy');
    expect(await code({ ...POLICY, extra: 1 })).toBe('invalid_change');
    expect(await code(null)).toBe('invalid_change');
    const { as: other } = await deviceOf(env, [{ actions: ['dba:workload:read'] }]);
    expect((await other('POST', PATH, { kind: 'trust_policy_add', params: POLICY })).body.code).toBe('insufficient_scope');
    const resources = Array.from({ length: 20 }, (_, i) => `@alice/${String(i).padStart(200, 'r')}`);
    expect((await ask('trust_policy_add', { ...POLICY, grants: [1, 2, 3].map(() => ({ actions: ['subetha:publish'], resources })) })).status).toBe(413);
  });

  it('makes and charges one policy when an attempt stops part way', async () => {
    const make = () => rpc(env.ACCOUNTS, 'alice', 'create-trust-policy', { input: { ...POLICY, bearer_allowed: false, token_lifetime_s: 900 }, id: 'wtp_0123456789ABCDEF', status: null, price: price('trust_change') });
    expect((await make()).cost_microdollars).toBe(price('trust_change'));
    expect(await make()).toMatchObject({ id: 'wtp_0123456789ABCDEF', cost_microdollars: 0 });
    expect(await policies()).toHaveLength(1);
  });
});

describe('trust_policy_remove', () => {
  it('says what stops, and stops it', async () => {
    const { id } = (await owner('POST', POLICIES, POLICY)).body;
    expect((await as('DELETE', `${POLICIES}/${id}`)).body.change_request.kind).toBe('trust_policy_remove');
    const asked = await ask('trust_policy_remove', { policy: id });
    expect(asked.body.summary).toContain('“site release”'); expect(asked.body.summary).toContain('It was used 0 times');
    expect((await exchange(id)).status).toBe(200);
    expect((await approve(asked.body)).body).toMatchObject({ status: 'applied', result: { policy: id, deleted: true } });
    expect((await exchange(id)).status).toBe(404);
    expect((await ask('trust_policy_remove', { policy: id })).body.code).toBe('not_found');
  });

  it('finishes when the policy went but its index did not', async () => {
    const { id } = (await owner('POST', POLICIES, POLICY)).body;
    const asked = await ask('trust_policy_remove', { policy: id });
    await rpc(env.ACCOUNTS, 'alice', 'delete-trust-policy', { id });
    expect((await approve(asked.body)).body.status).toBe('applied');
    await expect(rpc(env.REGISTRY, 'global', 'trust-policy-account', { id })).rejects.toMatchObject({ status: 404 });
  });
});

it('adds, lists and removes policies over MCP', async () => {
  const asked = await tool('add_trust_policy', { ...POLICY, wait_seconds: 3600 });
  expect(asked).toMatchObject({ status: 'pending', kind: 'trust_policy_add', approve_url: expect.any(String) });
  const { result } = (await approve(asked)).body;
  expect((await tool('list_trust_policies', {})).items).toMatchObject([{ id: result.policy }]);
  const gone = await tool('remove_trust_policy', { policy: result.policy });
  await approve(gone);
  expect(await policies()).toEqual([]);
});
