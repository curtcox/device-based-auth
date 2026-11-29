import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { scheduleCompaction } from './shared.js';

export const MAX_TRUST_POLICIES = 50;
const policyKey = id => `wtp:${id}`;

/**
 * Workload trust policies (STATUS B17 VX5, todo/vendor_integrations.md §4): which workloads (a
 * GitHub repository's workflows, a Google service account) may exchange their own OIDC tokens
 * for a short-lived workload credential on this account, and with which grants. Also the
 * single-use record of each exchanged token's `jti`. Mixed into AccountDO (account-do.js).
 */
export class AccountTrustPolicies {
  visiblePolicy(p) {
    return { id: p.id, kind: p.kind, name: p.name, match: p.match, aud: p.aud, grants: p.grants, token_lifetime_s: p.token_lifetime_s, created_at: p.created_at, last_used_at: p.last_used_at ?? null, uses: p.uses ?? 0 };
  }

  async op_list_trust_policies() {
    return { items: [...(await this.storage.list({ prefix: 'wtp:' })).values()].map(p => this.visiblePolicy(p)) };
  }

  async op_get_trust_policy({ id }) {
    const policy = await this.storage.get(policyKey(id));
    assert(policy, 'not_found', 'Trust policy not found', 404);
    return this.visiblePolicy(policy);
  }

  /** Create a policy (cleaned and validated by api/workload.js), charging `price` (trust_change). */
  async op_create_trust_policy({ input, id, price }, now) {
    const policy = { id, ...input, created_at: now };
    const paid = await this.tx(async tx => {
      assert((await tx.list({ prefix: 'wtp:' })).size < MAX_TRUST_POLICIES, 'too_many_policies', `An account can have at most ${MAX_TRUST_POLICIES} trust policies`, 409);
      const paid = await charge(tx, { id: `policy-${id}`, kind: 'trust_change', amount: price, detail: { policy: id, kind: policy.kind } }, now);
      await tx.put(policyKey(id), policy);
      await this.audit(tx, now, 'trust_policy.created', { policy: id, kind: policy.kind, match: policy.match, aud: policy.aud });
      await scheduleCompaction(tx, now);
      return paid;
    });
    // Takeover-sensitive: a new policy lets code outside this account act for it.
    await this.alert({ title: 'Workload trust policy added', body: `"${policy.name}" lets ${policy.kind === 'github' ? `GitHub Actions in repository ${policy.match.repository_id}` : `Google service account ${policy.match.service_account_id}`} get credentials for ${policy.aud.join(', ')}.`, path: '#workload', tag: `wtp-${id}` }, now);
    return { ...this.visiblePolicy(policy), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
  }

  async op_delete_trust_policy({ id }, now) {
    return this.tx(async tx => {
      const policy = await tx.get(policyKey(id));
      assert(policy, 'not_found', 'Trust policy not found', 404);
      await tx.delete(policyKey(id));
      await this.audit(tx, now, 'trust_policy.deleted', { policy: id, kind: policy.kind });
      return { deleted: true, id };
    });
  }

  /** The stored policy for the exchange (internal). */
  async op_trust_policy_for_exchange({ id }) {
    const policy = await this.storage.get(policyKey(id));
    assert(policy, 'unknown_policy', 'No such trust policy', 404);
    return policy;
  }

  /**
   * Claim an exchanged token's id once (`key` is a hash of issuer and jti). Kept until the token
   * expires, then pruned by the alarm. Refuses a replay with 409 token_replayed.
   */
  async op_claim_workload_jti({ key, expires_at, policy }, now) {
    return this.tx(async tx => {
      assert(!(await tx.get(`wljti:${key}`)), 'token_replayed', 'This token was already exchanged', 409);
      await tx.put(`wljti:${key}`, { expires_at: Math.max(expires_at, now + 60000) });
      await this.scheduleWake(tx, Math.max(expires_at, now + 60000));
      const p = await tx.get(policyKey(policy));
      if (p) await tx.put(policyKey(policy), { ...p, last_used_at: now, uses: (p.uses ?? 0) + 1 });
      return { claimed: true };
    });
  }
}
