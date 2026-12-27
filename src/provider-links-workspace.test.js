import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { testEnv, call, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { rpc } from './utils/rpc.js';

// task B16 GO2, B17 VX2 (todo/google_integration.md §7.3): workspace links by domain-wide
// delegation. IAM signs the delegation JWT for the federated principal, Google's token endpoint
// trades it, and the token is DBA's own: never handed out, one user in the link's domains at a time.

const SA = 'dba-mail@my-project.iam.gserviceaccount.com';
const GMAIL = 'https://www.googleapis.com/auth/gmail.metadata';
const GROUPS = 'https://www.googleapis.com/auth/admin.directory.group.member.readonly';
const workspace = {
  provider: 'google', name: 'Mail watching', kinds: ['workspace'],
  target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', service_account: SA, domains: ['Example.com'], delegated_scopes: [GMAIL] }
};
let env; let sts; const realNow = Date.now; let t;

beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  env.PROVIDER_FETCH = combineFetchers(sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const create = body => call(env, 'POST', '/api/v1/links', { auth: 'alice', body });
const delegated = (id, user, scopes = [GMAIL]) => rpc(env.ACCOUNTS, 'alice', 'delegated-token', { id, user, scopes });

async function liveWorkspace() {
  const link = (await create(workspace)).body;
  sts.rules.push({ provider: 'google', exact: link.setup.subject });
  const verified = await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' });
  expect(verified.body, JSON.stringify(verified.body)).toMatchObject({ verified: true, status: 'live' });
  return link;
}

describe('Google workspace links (domain-wide delegation)', () => {
  it('names its domains and scopes, and its setup grants Token Creator, not impersonation', async () => {
    const link = (await create(workspace)).body;
    expect(link).toMatchObject({ kinds: ['workspace'], operations: ['workspace'], target: { service_account: SA, domains: ['example.com'], delegated_scopes: [GMAIL] } });
    expect(link.setup.snippets.gcloud).toContain('roles/iam.serviceAccountTokenCreator');
    expect(link.setup.snippets.gcloud).not.toContain('roles/iam.workloadIdentityUser');
    expect(link.setup.snippets.gcloud).toContain(`exactly these scopes: ${GMAIL}`);
  });

  it('refuses mixed kinds, a missing service account, bad domains and scopes it may not hold', async () => {
    for (const body of [
      { ...workspace, kinds: ['workspace', 'vertex'] },
      { ...workspace, target: { ...workspace.target, service_account: undefined } },
      { ...workspace, target: { ...workspace.target, domains: [] } },
      { ...workspace, target: { ...workspace.target, domains: ['not a domain'] } },
      { ...workspace, target: { ...workspace.target, delegated_scopes: ['https://mail.google.com/'] } },
      { ...workspace, kinds: ['vertex'] }
    ]) expect((await create(body)).body.code, JSON.stringify(body.kinds)).toBe('invalid_link');
  });

  it('verifies by having IAM sign for the federated principal, then never hands its token out', async () => {
    const link = await liveWorkspace();
    expect(sts.signed).toHaveLength(1);
    expect(sts.calls.some(c => c.url.includes(':generateAccessToken'))).toBe(false);
    expect(await call(env, 'POST', `/api/v1/links/${link.id}/token`, { auth: 'alice', body: { operation: 'workspace' } })).toMatchObject({ status: 403, body: { code: 'operation_not_handed_out' } });
  });

  it('tells the owner when Google stops taking it, though nobody asked for a token', async () => {
    const link = await liveWorkspace();
    sts.rules.length = 0; t += 2 * 3600000;
    const alert = vi.spyOn(env.ACCOUNTS.objects.get('alice'), 'alert').mockResolvedValue();
    await expect(delegated(link.id, 'bob@example.com')).rejects.toMatchObject({ code: 'link_exchange_failed' });
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.status).toBe('needs_attention');
    expect(alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'A provider link stopped working', tag: `link-${link.id}` }), t);
    await expect(delegated(link.id, 'bob@example.com')).rejects.toMatchObject({ code: 'link_not_live' });
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('acts as one user in its domains with its delegated scopes, cached per user', async () => {
    const link = await liveWorkspace();
    sts.delegations.push({ client: SA, scopes: [GMAIL] });
    const bob = await delegated(link.id, 'Bob@example.com');
    expect(bob).toMatchObject({ user: 'bob@example.com', access_token: expect.stringMatching(/^google-delegated-token-\d+-bob@example\.com$/) });
    const claims = sts.signed.at(-1).payload;
    expect(claims).toMatchObject({ iss: SA, sub: 'bob@example.com', scope: GMAIL, aud: 'https://oauth2.googleapis.com/token' });
    expect(claims.exp - claims.iat).toBe(3600);
    expect((await delegated(link.id, 'bob@example.com')).access_token).toBe(bob.access_token);
    expect(sts.signed).toHaveLength(2);
    expect((await delegated(link.id, 'carol@example.com')).access_token).not.toBe(bob.access_token);

    await expect(delegated(link.id, 'mallory@other.example')).rejects.toMatchObject({ code: 'mailbox_not_in_link' });
    await expect(delegated(link.id, 'bob@example.com', [GROUPS])).rejects.toMatchObject({ code: 'scope_not_delegated' });
  });

  it('answers delegation_refused when the super admin has not granted the scopes, leaving the link live', async () => {
    const link = await liveWorkspace();
    await expect(delegated(link.id, 'bob@example.com')).rejects.toMatchObject({ code: 'delegation_refused', status: 403 });
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.status).toBe('live');
  });
});
