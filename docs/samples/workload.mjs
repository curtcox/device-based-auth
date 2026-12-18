// Keyless workloads and provider links (task B17, wave 0): a CI job gets a credential with no
// stored secret, and DBA reaches Google Cloud, Azure and Cloudflare with no stored key either.
//
// Run against dev:local (`npm run test:samples` runs it with fake GitHub, Google, Microsoft and
// cloudflare-sts endpoints). Three parts:
//   1. The owner trusts one GitHub repository's main branch (a trust policy), once.
//   2. A job in that repository runs `dba workload token`: GitHub's OIDC token is exchanged for a
//      credential bound to a key made in the job. No secret is stored in the repository.
//   3. The owner links a Google Cloud project, an Azure app and a Cloudflare token broker: DBA
//      prints the one rule to add in each (gcloud / az / Cedar), checks it works, checks a random
//      subject is refused (the negative probe), then hands out short-lived vendor tokens.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const origin = process.env.DBA_ORIGIN || 'http://localhost:8787';
const owner = `workload-sample-${crypto.randomUUID()}`;
async function api(method, path, body) {
  const response = await fetch(`${origin}${path}`, { method, headers: { Authorization: `LocalDev ${owner}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json(); assert.equal(response.status, 200, `${method} ${path}: ${JSON.stringify(data)}`); return data;
}
assert.equal((await (await fetch(`${origin}/api/public/config`)).json()).local, true, 'This sample creates local accounts only');
await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1_000_000 });

// 1. The owner's side, once: trust main of one repository, by its numeric ids (never by name).
const policy = await api('POST', '/api/v1/workload/trust-policies', {
  kind: 'github', name: 'publish from main',
  match: { repository_id: process.env.GITHUB_REPOSITORY_ID, repository_owner_id: process.env.GITHUB_REPOSITORY_OWNER_ID, ref: ['refs/heads/main'] },
  aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], token_lifetime_s: 900
});
console.log(`Trust policy ${policy.id}: ${policy.name}`);

// 2. The job's side (in a workflow with `permissions: id-token: write`; setup-dba runs the same).
const home = mkdtempSync(join(tmpdir(), 'dba-workload-'));
try {
  const dba = (...args) => execFileSync(process.execPath, ['packages/cli/dba.js', ...args], { env: { ...process.env, DBA_ORIGIN: origin, DBA_HOME: home, DBA_AUTO_RENEW: '0' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  dba('workload', 'token', '--policy', policy.id);
  const status = JSON.parse(dba('status', '--json'));
  assert.deepEqual(status.credential.aud, ['hashbin.org']); assert.equal(status.credential.wl?.github?.repository_id, process.env.GITHUB_REPOSITORY_ID);
  console.log(`ok workload credential for ${process.env.GITHUB_REPOSITORY} on ${process.env.GITHUB_REF}, no stored secret`);
} finally { rmSync(home, { recursive: true, force: true }); }

// 3. Provider links: DBA is the identity provider; the vendor trusts one exact subject.
async function link(body, snippet, operation) {
  const created = await api('POST', '/api/v1/links', body);
  console.log(`Link ${created.id} (${created.provider}). Add this rule, then DBA checks it:`);
  console.log(created.setup.snippets[snippet]);
  let verified;
  for (let i = 0; i < 30; i++) {
    verified = await api('POST', `/api/v1/links/${created.id}/verify`);
    if (verified.status !== 'verifying') break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.equal(verified.status, 'live', JSON.stringify(verified.last_error));
  const token = await api('POST', `/api/v1/links/${created.id}/token`, { operation });
  assert.equal(token.token_type, 'Bearer');
  console.log(`ok ${body.provider} link live (a random subject was refused), ${operation} token for ${token.expires_in} s`);
}
await link({ provider: 'google', name: 'Vertex', kinds: ['vertex'], target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'sample-project', region: 'us-central1' } }, 'gcloud', 'vertex');
await link({ provider: 'microsoft', name: 'Foundry', kinds: ['foundry'], target: { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } }, 'az', 'foundry');
// A broker the owner runs (cloudflare-sts) holds the Cloudflare secret; DBA is one of its OIDC
// providers, and its Cedar policy gives one profile to this link's subject alone.
await link({ provider: 'oidc_broker', name: 'Cloudflare deploys', kinds: ['api'], target: { broker: 'https://cloudflare-sts-api.example.workers.dev', scope: 'deploy' } }, 'policy', 'token');
