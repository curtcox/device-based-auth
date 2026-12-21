/** `dba workload`: `policies` (trust-policies.js), and `token`: a workload credential for CI and cloud jobs, with no stored secret (task B17 VX5). */
import { inspectCredential } from '@devicebasedauth/verify';
import { secondsOption } from '../args.js';
import { newDeviceKey, saveDeviceKey } from '../device-key.js';
import { describeCredential } from '../credentials.js';
import { tokenSource, workloadOidcToken, workloadExchangeBody } from '../workload.js';
import { out, note, writePrivate, ensureDir } from './profile.js';
import { trustPoliciesCommand } from './trust-policies.js';

/**
 * Exchange this environment's OIDC token for a credential bound to a fresh key, kept in the
 * profile (key in a 0600 file: a CI runner has no keychain, and the key dies with the runner).
 * Later steps use it like any device: `dba curl`, `dba token --aud …`, `dba headers`.
 */
async function workloadToken(profile, { options }) {
  const source = tokenSource(options.source, process.env);
  const subjectToken = await workloadOidcToken(source, { audience: new URL(profile.origin).origin, env: process.env, fetch: globalThis.fetch });
  if (options.bearer) {
    // The bearer form (policies with bearer_allowed): nothing is saved; the token goes to stdout
    // for a curl in the same step, e.g. -H "Authorization: Bearer $(dba workload token --bearer …)".
    const result = await profile.client.request('POST', '/api/v1/workload/token', { body: workloadExchangeBody({ policy: options.policy, subjectToken, bearer: true, audience: options.audience }) });
    note(`Bearer token for ${result.audience}, valid ${result.expires_in} s (cost ${result.cost_microdollars} µ$, charged to the policy owner).`);
    out(result.access_token);
    return;
  }
  const key = await newDeviceKey();
  const body = workloadExchangeBody({ policy: options.policy, subjectToken, publicJwk: key.publicJwk, lifetime: secondsOption(options.lifetime, 'lifetime') });
  const result = await profile.client.request('POST', '/api/v1/workload/token', { body });
  const saved = await saveDeviceKey(key, { mode: 'file' });
  await ensureDir(profile.paths.dir);
  await writePrivate(profile.paths.key, `${JSON.stringify(saved.file, null, 2)}\n`);
  await writePrivate(profile.paths.credential, `${result.credential}\n`);
  await writePrivate(profile.paths.config, `${JSON.stringify({ ...profile.config, origin: profile.origin }, null, 2)}\n`);
  for (const line of describeCredential(inspectCredential(result.credential).payload)) note(line);
  note(`Workload credential saved in ${profile.paths.dir} (cost ${result.cost_microdollars} µ$, charged to the policy owner).`);
  if (options.print) out(result.credential);
}

export async function workloadCommand(profile, { options, positionals: [sub, ...rest] }) {
  if (sub === 'policies') return trustPoliciesCommand(profile, { options, positionals: rest });
  if (sub === 'token') return workloadToken(profile, { options });
  note('Usage: dba workload token --policy wtp_… [--source github|google|env] [--lifetime SECONDS] [--bearer [--audience SITE]], or dba workload policies [list|show|add|remove]');
  return 1;
}
