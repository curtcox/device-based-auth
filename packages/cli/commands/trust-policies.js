/** `dba workload policies` (^trust-policy-requests): which CI jobs and cloud workloads may get credentials. */
import { UsageError } from '../errors.js';
import { accountAuth, out, readTextFile } from './profile.js';
import { changeOrAsk } from './changes.js';

const PATH = '/api/v1/workload/trust-policies';
const USAGE = 'dba workload policies [list | show POLICY | add --file POLICY.json [--wait SECONDS] | remove POLICY [--wait SECONDS]]';

const lineOf = p => `${p.id}  ${p.kind}  for ${p.aud.join(', ')}  used ${p.uses}×  ${p.name}`;

/** Readable lines for one policy: everything a workload must match, and what it then gets. */
export function describePolicy(p) {
  return [lineOf(p), ...Object.entries(p.match).map(([field, value]) => `  ${field}: ${[value].flat().join(', ')}`),
    `  credentials last up to ${p.token_lifetime_s} s${p.bearer_allowed ? '; five-minute bearer tokens allowed' : ''}`, ...p.grants.map(g => `  grant: ${JSON.stringify(g)}`)];
}

async function policyFrom(file) {
  const text = file === undefined ? null : await readTextFile(file);
  if (typeof text !== 'string') throw new UsageError(file === undefined ? `Usage: ${USAGE}` : `Cannot read ${file}`);
  try { return JSON.parse(text); } catch { throw new UsageError('--file must hold the policy as JSON: { "kind", "name", "match", "aud", "grants" }'); }
}

const print = (options, value, lines) => { for (const line of options.json ? [JSON.stringify(value, null, 2)] : lines) out(line); return 0; };

const ACTIONS = {
  async list(profile, { options }) {
    const { items } = await profile.client.request('GET', PATH, await accountAuth(profile, 'workload:read'));
    return print(options, { items }, items.length ? items.map(lineOf) : ['No trust policies: no CI job or cloud workload can get credentials.']);
  },
  async show(profile, { options, path }) {
    const policy = await profile.client.request('GET', path, await accountAuth(profile, 'workload:read'));
    return print(options, policy, describePolicy(policy));
  },
  async add(profile, { options }) {
    const body = await policyFrom(options.file);
    const made = await changeOrAsk(profile, await accountAuth(profile, 'workload:write'), options, { method: 'POST', path: PATH, body, kind: 'trust_policy_add', onAnswer: change => { if (change.result?.policy && !options.json) out(`Use it in the job: dba workload token --policy ${change.result.policy}`); } });
    return typeof made === 'number' ? made : print(options, made, [`Added ${made.id} "${made.name}". Use it in the job: dba workload token --policy ${made.id}`]);
  },
  async remove(profile, { options, id, path }) {
    const made = await changeOrAsk(profile, await accountAuth(profile, 'workload:write'), options, { method: 'DELETE', path, kind: 'trust_policy_remove', params: { policy: id } });
    return typeof made === 'number' ? made : print(options, made, [`Removed ${id}. Its workloads get no more credentials.`]);
  }
};

export async function trustPoliciesCommand(profile, { options, positionals: [sub = 'list', id] }) {
  if (!Object.hasOwn(ACTIONS, sub) || (['show', 'remove'].includes(sub) && !id)) throw new UsageError(`Usage: ${USAGE}`);
  return ACTIONS[sub](profile, { options, id, path: `${PATH}/${encodeURIComponent(id ?? '')}` });
}
