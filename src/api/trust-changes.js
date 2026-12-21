import { rpc } from '../utils/rpc.js';
import { describeGrant } from '../../packages/verify/src/grants.js';
import { trustAdapter } from '../providers/trust/index.js';
import { cleanPolicy, createPolicy, removePolicy, POLICY_FIELDS } from './workload.js';
import { exactly } from './change-text.js';

/**
 * The change kinds that add and remove a workload trust policy (todo/owner_requests.md,
 * ^trust-policy-requests): which code outside the account may get credentials for it, and to do
 * what. What the owner reads names every condition and every grant, in full.
 */

const policies = (env, account) => rpc(env.ACCOUNTS, account, 'list-trust-policies').then(({ items }) => items);
const sourceOf = ({ kind, match }) => trustAdapter(kind).sourceText(match);

/** What a policy lets its workloads do, in the owner's words. */
function allowsText({ aud, grants, token_lifetime_s, bearer_allowed }) {
  return [
    `get credentials for ${aud.join(', ')} lasting up to ${token_lifetime_s} seconds: ${grants.map(grant => describeGrant(grant).replace(/\.$/, '')).join('; ')}`,
    ...(bearer_allowed ? ['It may also take five-minute bearer tokens, which work for whoever holds them'] : [])
  ].join('. ');
}

export const TRUST_CHANGES = {
  trust_policy_add: {
    scope: 'workload:write',
    async prepare(env, account, params) {
      exactly(params, POLICY_FIELDS);
      const input = await cleanPolicy(env, params, account);
      return { params: input, summary: `Add the trust policy “${input.name}”, which lets ${sourceOf(input)} ${allowsText(input)}` };
    },
    async apply(env, account, params, { id }) {
      const made = await createPolicy(env, account, params, id.replace(/^chg_/, 'wtp_'));
      return { policy: made.id, name: made.name, kind: made.kind, cost_microdollars: made.cost_microdollars };
    }
  },
  trust_policy_remove: {
    scope: 'workload:write',
    async prepare(env, account, params) {
      exactly(params, ['policy']);
      const policy = await rpc(env.ACCOUNTS, account, 'get-trust-policy', { id: params.policy });
      return { params: { policy: policy.id }, summary: `Remove the trust policy “${policy.name}” (${policy.id}): ${sourceOf(policy)} can no longer get credentials for ${policy.aud.join(', ')}. It was used ${policy.uses === 1 ? 'once' : `${policy.uses} times`}` };
    },
    async apply(env, account, { policy }) {
      await removePolicy(env, account, policy, { gone: !(await policies(env, account)).some(p => p.id === policy) });
      return { policy, deleted: true };
    }
  }
};
