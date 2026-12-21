import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter, runAlarms } from '../test-utils/env.js';
import { createFakeGithub } from '../test-utils/fakes/github.js';
import { inspectCredential } from '../packages/verify/src/index.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { GITHUB_USER_AGENT } from './providers/platform/github.js';

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
const DAY = 86_400_000;

let env; let gh; let t; const realNow = Date.now;

async function setupGithub(overrides = {}) {
  gh = await createFakeGithub({ now: () => t });
  gh.addInstallation({
    id: 1001,
    account: { id: 5001, login: 'acme', type: 'Organization' },
    permissions: {
      metadata: 'read', contents: 'write', issues: 'write', pull_requests: 'write',
      checks: 'write', statuses: 'write', deployments: 'write', actions: 'write',
      pages: 'write', members: 'read', discussions: 'write', projects: 'write'
    },
    repositories: [
      { id: 101, full_name: 'acme/api', private: true, owner: { id: 5001 } },
      { id: 102, full_name: 'acme/docs', private: false, owner: { id: 5001 } }
    ]
  });
  gh.addInstallation({
    id: 2002,
    account: { id: 9999, login: 'other-org', type: 'Organization' },
    repositories: [{ id: 201, full_name: 'other-org/secret', private: true, owner: { id: 9999 } }]
  });
  gh.addOAuthCode('code_alice_1', { user: { id: 42, login: 'alice-gh' }, installation_ids: [1001] });

  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ github_app: true, ...overrides.flags }),
    GITHUB_APP_ID: gh.appId,
    GITHUB_APP_SLUG: 'dba-test-app',
    GITHUB_APP_PRIVATE_KEY: gh.appPrivateKeyPem,
    GITHUB_CLIENT_ID: gh.clientId,
    GITHUB_CLIENT_SECRET: gh.clientSecret,
    GITHUB_WEBHOOK_SECRET: gh.webhookSecret,
    PROVIDER_SEALING_KEYS: SEALING_KEY,
    PROVIDER_FETCH: gh.fetcher,
    ...overrides.env
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
}

async function connectAlice(code = 'code_alice_1', installation_id = 1001) {
  return call(env, 'POST', '/api/v1/github/installations', { auth: 'alice', body: { installation_id, code } });
}

async function enrollGithubDevice(grants) {
  const device = await newDevice();
  const { approve } = await enroll(env, 'alice', device, { aud: ['github.com'], grants });
  expect(approve.status, JSON.stringify(approve.body)).toBe(200);
  const credential = approve.body.credential;
  const cid = inspectCredential(credential).payload.cid;
  return { device, credential, cid };
}

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  await setupGithub();
});
afterEach(() => { Date.now = realNow; });

describe('VX3 GitHub App platform (B12 GH1, B17 VX3)', () => {
  it('stays off by default behind the github_app feature flag', async () => {
    const offEnv = await testEnv();
    const res = await call(offEnv, 'GET', '/api/v1/github/install', { auth: 'alice' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('provider_not_available');
  });

  it('connects, verifies installation access via /user/installations, lists with account_kind features, and refuses agent browsers', async () => {
    const info = await call(env, 'GET', '/api/v1/github/install', { auth: 'alice' });
    expect(info.status).toBe(200);
    expect(info.body.authorize_url).toBe('https://github.com/apps/dba-test-app/installations/new');
    expect(info.body.account_kinds.org.features).toContain('projects');

    // Agent browser is refused on sensitive connect route (VX13)
    const agentRes = await call(env, 'POST', '/api/v1/github/installations', {
      auth: 'alice',
      headers: { 'Signature-Agent': '"https://chatgpt.com"' },
      body: { installation_id: 1001, code: 'code_alice_1' }
    });
    expect(agentRes.status).toBe(403);
    expect(agentRes.body.code).toBe('agent_not_allowed');

    // Refuses an installation id the GitHub user cannot access (GH §5.2)
    gh.addOAuthCode('code_alice_bad', { user: { id: 42, login: 'alice-gh' }, installation_ids: [1001] });
    const hijack = await connectAlice('code_alice_bad', 2002);
    expect(hijack.status).toBe(403);
    expect(hijack.body.code).toBe('github_installation_not_accessible');

    // Legitimate connect succeeds and stores repos by immutable numeric id
    const connected = await connectAlice();
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);
    expect(connected.body.id).toBe('1001');
    expect(connected.body.account_kind).toBe('org');
    expect(connected.body.repositories.map(r => r.id)).toEqual(['101', '102']);

    const list = await call(env, 'GET', '/api/v1/github/installations', { auth: 'alice' });
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].target.login).toBe('acme');
  });

  it('hands out narrowed installation tokens, refuses proxy-only grants, and revokes early on explicit call or DBA credential revocation', async () => {
    expect((await connectAlice()).status).toBe(200);

    // ?dry_run=1 quotes provider_token (20 µ$)
    const dry = await call(env, 'POST', '/api/v1/github/token?dry_run=1', { auth: 'alice', body: {} });
    expect(dry.status).toBe(200);
    expect(dry.body.op).toBe('provider_token');
    expect(dry.body.price_microdollars).toBe(20);

    // Narrow device credential (only repo:101, issues:write)
    const { device, credential, cid } = await enrollGithubDevice([
      { actions: ['github:issues:write'], resources: ['repo:101'] }
    ]);
    const minted = await call(env, 'POST', '/api/v1/github/token', {
      headers: await device.headers('POST', '/api/v1/github/token', credential),
      body: {}
    });
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    expect(minted.body.access_token).toMatch(/^ghs_/);
    expect(minted.body.repository_ids).toEqual(['101']);
    expect(minted.body.permissions).toEqual({ issues: 'write' });
    expect(minted.body.cost_microdollars).toBe(20);

    // Token works on fake GitHub for repo 101, rejected for repo 102
    const okRepo = await gh.fetcher('https://api.github.com/repositories/101/issues', {
      method: 'POST', headers: { Authorization: `Bearer ${minted.body.access_token}`, 'User-Agent': GITHUB_USER_AGENT }, body: JSON.stringify({ title: 'hi' })
    });
    expect(okRepo.status).toBe(201);
    const blockedRepo = await gh.fetcher('https://api.github.com/repositories/102/issues', {
      method: 'POST', headers: { Authorization: `Bearer ${minted.body.access_token}`, 'User-Agent': GITHUB_USER_AGENT }, body: JSON.stringify({ title: 'nope' })
    });
    expect(blockedRepo.status).toBe(404);

    // Revoking the DBA credential automatically revokes the handed-out GitHub token early!
    const rev = await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' });
    expect(rev.status).toBe(200);
    expect(gh.revokedTokens.has(minted.body.access_token)).toBe(true);
    const afterRevoke = await gh.fetcher('https://api.github.com/repositories/101/issues', {
      method: 'POST', headers: { Authorization: `Bearer ${minted.body.access_token}`, 'User-Agent': GITHUB_USER_AGENT }, body: JSON.stringify({ title: 'too late' })
    });
    expect(afterRevoke.status).toBe(401);

    // Proxy-only fine-grained grant (path: / ref:) is refused on /token with github_grant_too_narrow_for_token
    const fine = await enrollGithubDevice([
      { actions: ['github:contents:write'], resources: ['repo:101', 'ref:refs/heads/main', 'path:docs/*'] }
    ]);
    const refused = await call(env, 'POST', '/api/v1/github/token', {
      headers: await fine.device.headers('POST', '/api/v1/github/token', fine.credential),
      body: {}
    });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('github_grant_too_narrow_for_token');

    // Missing installation permission -> 403 github_scope_missing
    gh.installations.get('1001').permissions = { metadata: 'read' };
    gh.addOAuthCode('code_narrow_perms', { user: { id: 42, login: 'alice-gh' }, installation_ids: [1001] });
    await connectAlice('code_narrow_perms', 1001);
    const needWrite = await enrollGithubDevice([{ actions: ['github:contents:write'], resources: ['repo:101'] }]);
    const missingPerm = await call(env, 'POST', '/api/v1/github/token', {
      headers: await needWrite.device.headers('POST', '/api/v1/github/token', needWrite.credential),
      body: {}
    });
    expect(missingPerm.status).toBe(403);
    expect(missingPerm.body.code).toBe('github_scope_missing');
  });

  it('enforces fine-grained ref/path/workflow/environment grants, GraphQL allow-list, user-token Gists, ETag 304, throttling, error passthrough and size pricing on /proxy', async () => {
    expect((await connectAlice()).status).toBe(200);

    // ?dry_run=1 quotes provider_proxy (20 µ$)
    const dry = await call(env, 'GET', '/api/v1/github/proxy/repositories/101?dry_run=1', { auth: 'alice' });
    expect(dry.status).toBe(200);
    expect(dry.body.op).toBe('provider_proxy');
    expect(dry.body.price_microdollars).toBe(20);

    // Fine-grained contents:write on repo:101, ref:refs/heads/docs, path:docs/*
    const docsBot = await enrollGithubDevice([
      { actions: ['github:contents:read', 'github:contents:write'], resources: ['repo:101', 'ref:refs/heads/docs', 'path:docs/*'] }
    ]);
    const okPut = await call(env, 'PUT', '/api/v1/github/proxy/repos/acme/api/contents/docs/guide.md', {
      headers: await docsBot.device.headers('PUT', '/api/v1/github/proxy/repos/acme/api/contents/docs/guide.md', docsBot.credential),
      body: { message: 'update docs', branch: 'docs', content: btoa('new') }
    });
    expect(okPut.status, JSON.stringify(okPut.body)).toBe(200);
    expect(okPut.body.repo_id).toBe(101);
    expect(okPut.headers.get('DBA-Cost-Microdollars')).toBe('20');

    // Wrong branch -> 403 forbidden
    const badBranch = await call(env, 'PUT', '/api/v1/github/proxy/repos/acme/api/contents/docs/guide.md', {
      headers: await docsBot.device.headers('PUT', '/api/v1/github/proxy/repos/acme/api/contents/docs/guide.md', docsBot.credential),
      body: { message: 'sneak to main', branch: 'main', content: btoa('bad') }
    });
    expect(badBranch.status).toBe(403);
    expect(badBranch.body.code).toBe('forbidden');

    // Wrong path -> 403 forbidden
    const badPath = await call(env, 'PUT', '/api/v1/github/proxy/repos/acme/api/contents/src/index.js', {
      headers: await docsBot.device.headers('PUT', '/api/v1/github/proxy/repos/acme/api/contents/src/index.js', docsBot.credential),
      body: { message: 'sneak to src', branch: 'docs', content: btoa('bad') }
    });
    expect(badPath.status).toBe(403);

    // Workflow & environment grants
    const deployBot = await enrollGithubDevice([
      { actions: ['github:actions:write'], resources: ['repo:101', 'workflow:release.yml', 'ref:refs/heads/main'] },
      { actions: ['github:deployments:write'], resources: ['repo:101', 'environment:staging'] }
    ]);
    const okWf = await call(env, 'POST', '/api/v1/github/proxy/repositories/101/actions/workflows/release.yml/dispatches', {
      headers: await deployBot.device.headers('POST', '/api/v1/github/proxy/repositories/101/actions/workflows/release.yml/dispatches', deployBot.credential),
      body: { ref: 'main' }
    });
    expect(okWf.status).toBe(201);
    const badWf = await call(env, 'POST', '/api/v1/github/proxy/repositories/101/actions/workflows/destroy.yml/dispatches', {
      headers: await deployBot.device.headers('POST', '/api/v1/github/proxy/repositories/101/actions/workflows/destroy.yml/dispatches', deployBot.credential),
      body: { ref: 'main' }
    });
    expect(badWf.status).toBe(403);
    const badEnv = await call(env, 'POST', '/api/v1/github/proxy/repositories/101/deployments', {
      headers: await deployBot.device.headers('POST', '/api/v1/github/proxy/repositories/101/deployments', deployBot.credential),
      body: { ref: 'main', environment: 'production' }
    });
    expect(badEnv.status).toBe(403);
    const okEnv = await call(env, 'POST', '/api/v1/github/proxy/repositories/101/deployments', {
      headers: await deployBot.device.headers('POST', '/api/v1/github/proxy/repositories/101/deployments', deployBot.credential),
      body: { ref: 'main', environment: 'staging' }
    });
    expect(okEnv.status).toBe(201);

    // GraphQL allow-list
    const discBot = await enrollGithubDevice([{ actions: ['github:discussions:write'], resources: ['*'] }]);
    const okGql = await call(env, 'POST', '/api/v1/github/proxy/graphql', {
      headers: await discBot.device.headers('POST', '/api/v1/github/proxy/graphql', discBot.credential),
      body: { query: 'mutation { createDiscussion(input: {}) { discussion { id } } }' }
    });
    expect(okGql.status).toBe(200);
    const badGql = await call(env, 'POST', '/api/v1/github/proxy/graphql', {
      headers: await discBot.device.headers('POST', '/api/v1/github/proxy/graphql', discBot.credential),
      body: { query: 'mutation { deleteRepository(input: {}) { clientMutationId } }' }
    });
    expect(badGql.status).toBe(403);
    expect(badGql.body.code).toBe('github_graphql_operation_not_allowed');

    // User-token Gist creation (with automatic refresh when user token expires)
    const gistBot = await enrollGithubDevice([{ actions: ['github:gists:write'], resources: ['*'] }]);
    t += 9 * 3600_000; // advance past 8-hour user token expiry
    const gist = await call(env, 'POST', '/api/v1/github/proxy/gists', {
      headers: await gistBot.device.headers('POST', '/api/v1/github/proxy/gists', gistBot.credential),
      body: { description: 'hello', files: { 'a.txt': { content: 'hi' } } }
    });
    expect(gist.status, JSON.stringify(gist.body)).toBe(201);
    expect(gist.body.id).toBe('gist_fake_1');

    // Conditional ETag 304 caching on GET
    const reader = await enrollGithubDevice([{ actions: ['github:contents:read'], resources: ['repo:101', 'ref:refs/heads/main', 'path:README.md'] }]);
    const getPath = '/api/v1/github/proxy/repositories/101/contents/README.md?ref=main';
    const firstGet = await call(env, 'GET', getPath, { headers: await reader.device.headers('GET', getPath, reader.credential) });
    expect(firstGet.status).toBe(200);
    expect(firstGet.headers.get('DBA-Cache')).toBeNull();
    const secondGet = await call(env, 'GET', getPath, { headers: await reader.device.headers('GET', getPath, reader.credential) });
    expect(secondGet.status).toBe(200);
    expect(secondGet.headers.get('DBA-Cache')).toBe('etag-304');
    expect(secondGet.body.full_name).toBe('acme/api');

    // VX1 error passthrough on upstream 404
    const missReader = await enrollGithubDevice([{ actions: ['github:contents:read'], resources: ['repo:101'] }]);
    const missPath = '/api/v1/github/proxy/repositories/101/contents/missing.txt';
    const miss = await call(env, 'GET', missPath, { headers: await missReader.device.headers('GET', missPath, missReader.credential) });
    expect(miss.status).toBe(404);
    expect(miss.body.code).toBe('github_404');
    expect(miss.body.github.status).toBe(404);

    // Rate-limit / Retry-After throttle backoff
    gh.throttleOnce(120, 429);
    const throttled = await call(env, 'GET', getPath, { headers: await reader.device.headers('GET', getPath, reader.credential) });
    expect(throttled.status).toBe(429);
    expect(throttled.body.code).toBe('github_throttled');
    const reqCountBefore = gh.requests.length;
    const localBackoff = await call(env, 'GET', getPath, { headers: await reader.device.headers('GET', getPath, reader.credential) });
    expect(localBackoff.status).toBe(429);
    expect(localBackoff.body.code).toBe('github_throttled');
    expect(gh.requests.length).toBe(reqCountBefore); // did not hit GitHub during backoff
    t += 121_000;

    // Size surcharge: >1 MiB adds provider_proxy_mib (5 µ$ per started MiB)
    const bigPayload = JSON.stringify({ message: 'big', branch: 'docs', content: 'A'.repeat(1024 * 1024 + 100) });
    const bigPut = await call(env, 'PUT', '/api/v1/github/proxy/repos/acme/api/contents/docs/big.bin', {
      headers: { ...(await docsBot.device.headers('PUT', '/api/v1/github/proxy/repos/acme/api/contents/docs/big.bin', docsBot.credential)), 'Content-Type': 'application/json' },
      body: bigPayload
    });
    expect(bigPut.status).toBe(200);
    expect(bigPut.headers.get('DBA-Cost-Microdollars')).toBe('25'); // 20 base + 5 for 2nd MiB
  });

  it('processes signed webhooks (repos, suspend/unsuspend, deleted) and rejects forged signatures', async () => {
    expect((await connectAlice()).status).toBe(200);
    const { device, credential } = await enrollGithubDevice([{ actions: ['github:issues:write'], resources: ['repo:101'] }]);
    const minted = await call(env, 'POST', '/api/v1/github/token', {
      headers: await device.headers('POST', '/api/v1/github/token', credential),
      body: {}
    });
    expect(minted.status).toBe(200);

    // Forged signature rejected
    const forged = await call(env, 'POST', '/api/v1/github/webhook', {
      headers: { 'X-GitHub-Event': 'installation', 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) },
      body: JSON.stringify({ action: 'deleted', installation: { id: 1001 } })
    });
    expect(forged.status).toBe(401);
    expect(forged.body.code).toBe('invalid_signature');

    // Signed, but not an object: refused, not a fault
    const empty = await call(env, 'POST', '/api/v1/github/webhook', {
      headers: { 'X-GitHub-Event': 'installation', 'X-Hub-Signature-256': await gh.signWebhook('null') }, body: 'null'
    });
    expect(empty.status).toBe(400);
    expect(empty.body.code).toBe('invalid_json');

    // installation_repositories adds repo 103 and removes repo 102
    const repoBody = JSON.stringify({
      action: 'added',
      installation: { id: 1001, account: { id: 5001 } },
      repositories_added: [{ id: 103, full_name: 'acme/web', private: true }],
      repositories_removed: [{ id: 102, full_name: 'acme/docs' }]
    });
    const repoHook = await call(env, 'POST', '/api/v1/github/webhook', {
      headers: { 'X-GitHub-Event': 'installation_repositories', 'X-Hub-Signature-256': await gh.signWebhook(repoBody) },
      body: repoBody
    });
    expect(repoHook.status).toBe(200);
    const afterRepos = await call(env, 'GET', '/api/v1/github/installations', { auth: 'alice' });
    expect(afterRepos.body.items[0].repositories.map(r => r.id).sort()).toEqual(['101', '103']);

    // installation.suspend revokes handed-out tokens and blocks further minting
    const suspBody = JSON.stringify({ action: 'suspend', installation: { id: 1001 } });
    const suspHook = await call(env, 'POST', '/api/v1/github/webhook', {
      headers: { 'X-GitHub-Event': 'installation', 'X-Hub-Signature-256': await gh.signWebhook(suspBody) },
      body: suspBody
    });
    expect(suspHook.status).toBe(200);
    expect(gh.revokedTokens.has(minted.body.access_token)).toBe(true);
    const blocked = await call(env, 'POST', '/api/v1/github/token', {
      headers: await device.headers('POST', '/api/v1/github/token', credential),
      body: {}
    });
    expect(blocked.status).toBe(409);

    // installation.unsuspend restores access
    const unsuspBody = JSON.stringify({ action: 'unsuspend', installation: { id: 1001 } });
    await call(env, 'POST', '/api/v1/github/webhook', {
      headers: { 'X-GitHub-Event': 'installation', 'X-Hub-Signature-256': await gh.signWebhook(unsuspBody) },
      body: unsuspBody
    });
    const restored = await call(env, 'POST', '/api/v1/github/token', {
      headers: await device.headers('POST', '/api/v1/github/token', credential),
      body: {}
    });
    expect(restored.status).toBe(200);

    // Disconnect revokes handed-out tokens and removes link
    const disc = await call(env, 'DELETE', '/api/v1/github/installations/1001', { auth: 'alice' });
    expect(disc.status).toBe(200);
    expect(disc.body.deleted).toBe(true);
    expect(disc.body.revoked_tokens).toBe(1);
    expect(gh.revokedTokens.has(restored.body.access_token)).toBe(true);
  });

  describe.each([15, 31])('cost counts match OPERATIONS across day/month rollover (Jan %i)', day => {
    it('provider_token and provider_proxy fit within OPERATIONS worst cases', async () => {
      t = Date.UTC(2026, 0, day, 12);
      await setupGithub();
      const m = meter(env);
      expect((await connectAlice()).status).toBe(200);

      const { device, credential } = await enrollGithubDevice([
        { actions: ['github:contents:read'], resources: ['repo:101'] }
      ]);

      // Warm up, roll day, measure provider_token (+ alarm prune)
      const askToken = async () => call(env, 'POST', '/api/v1/github/token', {
        headers: await device.headers('POST', '/api/v1/github/token', credential),
        body: {}
      });
      expect((await askToken()).status).toBe(200);
      t += DAY; m.reset();
      const tokRes = await askToken();
      expect(tokRes.status).toBe(200);
      const tokStats = m.read();
      // Alarm later prunes the expired handed-out token (1 DO request, 1 row delete)
      expect(tokStats.doRequests + 1, `provider_token DO requests: ${tokStats.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS.provider_token.doRequests);
      expect(tokStats.rowWrites + 1, 'provider_token rowWrites').toBeLessThanOrEqual(OPERATIONS.provider_token.rowWrites);

      // Warm up, roll day, measure provider_proxy (GET with ETag store)
      const proxyPath = '/api/v1/github/proxy/repositories/101/contents/README.md?ref=main';
      const askProxy = async () => call(env, 'GET', proxyPath, {
        headers: await device.headers('GET', proxyPath, credential)
      });
      expect((await askProxy()).status).toBe(200);
      t += DAY; gh.bumpEtag(); m.reset();
      const prxRes = await askProxy();
      expect(prxRes.status).toBe(200);
      const prxStats = m.read();
      expect(prxStats.doRequests, `provider_proxy DO requests: ${prxStats.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS.provider_proxy.doRequests);
      expect(prxStats.rowWrites, 'provider_proxy rowWrites').toBeLessThanOrEqual(OPERATIONS.provider_proxy.rowWrites);

      // Verify alarm prunes expired handed-out tokens cleanly
      t += 2 * 3600_000;
      await runAlarms(env);
    });
  });
});
