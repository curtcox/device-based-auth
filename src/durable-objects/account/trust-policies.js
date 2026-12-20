import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { scheduleCompaction } from './shared.js';
import { randomId } from '../../utils/ids.js';
import { MINUTE, DAY_SECONDS } from '../../utils/time.js';

/** A bearer-form service record lasts a year and is extended while the policy is used. */
const BEARER_RECORD_SECONDS = 365 * DAY_SECONDS;

export const MAX_TRUST_POLICIES = 50;
const policyKey = id => `wtp:${id}`;

/**
 * Workload trust policies (task B17 VX5, todo/vendor_integrations.md §4): which workloads (a
 * GitHub repository's workflows, a Google service account) may exchange their own OIDC tokens
 * for a short-lived workload credential on this account, and with which grants. Also the
 * single-use record of each exchanged token's `jti`. Mixed into AccountDO (account-do.js).
 */
export class AccountTrustPolicies {
  visiblePolicy(p) {
    return { id: p.id, kind: p.kind, name: p.name, match: p.match, aud: p.aud, grants: p.grants, token_lifetime_s: p.token_lifetime_s, bearer_allowed: p.bearer_allowed === true, ...(p.bearer_cid ? { bearer_cid: p.bearer_cid } : {}), created_at: p.created_at, last_used_at: p.last_used_at ?? null, uses: p.uses ?? 0 };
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
  async op_create_trust_policy({ input, id, status, price }, now) {
    const policy = { id, ...input, created_at: now };
    const paid = await this.tx(async tx => {
      assert((await tx.list({ prefix: 'wtp:' })).size < MAX_TRUST_POLICIES, 'too_many_policies', `An account can have at most ${MAX_TRUST_POLICIES} trust policies`, 409);
      const paid = await charge(tx, { id: `policy-${id}`, kind: 'trust_change', amount: price, detail: { policy: id, kind: policy.kind } }, now);
      if (policy.bearer_allowed) {
        // The bearer form's tokens have no key and no record of their own: they carry this one's
        // cid and status bit, listed under Credentials with one Revoke.
        assert(status, 'invalid_request', 'A status index is required for the bearer form', 500);
        const cid = randomId('crd'); const iat = Math.floor(now / 1000);
        await tx.put(`cred:${cid}`, { cid, jti: `${cid}.1`, version: 1, kind: 'service', purpose: 'workload-bearer', policy: id, device_id: randomId('dev'), aud: policy.aud, grants: policy.grants,
          status, device: { name: `${policy.name} (bearer)`, kind: 'workload' }, source: 'workload', created_at: now, iat, exp: iat + BEARER_RECORD_SECONDS, events: [{ at: now, type: 'issued', source: 'workload' }] });
        policy.bearer_cid = cid;
      }
      await tx.put(policyKey(id), policy);
      await this.audit(tx, now, 'trust_policy.created', { policy: id, kind: policy.kind, match: policy.match, aud: policy.aud });
      await scheduleCompaction(tx, now);
      return paid;
    });
    // Takeover-sensitive: a new policy lets code outside this account act for it.
    const source = policy.kind === 'github'
      ? `GitHub Actions in repository ${policy.match.repository_id}`
      : policy.kind === 'entra'
        ? `Entra principal ${policy.match.object_id} in tenant ${policy.match.tenant_id}`
        : policy.match.apps_script_client_id
          ? `Apps Script ${policy.match.apps_script_client_id} as Google user ${policy.match.subject}`
          : policy.match.spiffe_id
            ? `Google agent ${policy.match.spiffe_id}`
            : `Google service account ${policy.match.service_account_id}`;
    await this.alert({ title: 'Workload trust policy added', body: `"${policy.name}" lets ${source} get credentials for ${policy.aud.join(', ')}.`, path: '#workload', tag: `wtp-${id}` }, now);
    return { ...this.visiblePolicy(policy), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
  }

  async op_delete_trust_policy({ id }, now) {
    const result = await this.tx(async tx => {
      const policy = await tx.get(policyKey(id));
      assert(policy, 'not_found', 'Trust policy not found', 404);
      await tx.delete(policyKey(id));
      const record = policy.bearer_cid ? await tx.get(`cred:${policy.bearer_cid}`) : null;
      const revoked = record ? await this.revokeOne(tx, record, now, 'trust policy deleted') : false;
      await this.audit(tx, now, 'trust_policy.deleted', { policy: id, kind: policy.kind });
      return { deleted: true, id, revoked };
    });
    if (result.revoked) await this.deliverOutbox(now, { send: false });
    return { deleted: true, id };
  }

  /** The stored policy for the exchange (internal). */
  async op_trust_policy_for_exchange({ id }) {
    const policy = await this.storage.get(policyKey(id));
    assert(policy, 'unknown_policy', 'No such trust policy', 404);
    return policy;
  }

  /**
   * Claim an exchanged token's id once (`key` is a hash of issuer and jti). Kept until the token
   * expires, then pruned by the alarm. Refuses a replay with 409 token_replayed. The bearer form
   * (`bearer`) also charges `price` here and returns the policy's live service record, extending
   * it while the policy is in use.
   */
  async op_claim_workload_jti({ key, expires_at, policy, bearer = false, price = 0 }, now) {
    return this.tx(async tx => {
      assert(!(await tx.get(`wljti:${key}`)), 'token_replayed', 'This token was already exchanged', 409);
      const p = await tx.get(policyKey(policy));
      let record = null; let charged = 0;
      if (bearer) {
        record = p?.bearer_cid ? await tx.get(`cred:${p.bearer_cid}`) : null;
        assert(record && !record.revoked_at && record.exp * 1000 > now, 'bearer_revoked', 'This policy\'s bearer tokens were revoked; create the policy again to allow them', 403);
        const iat = Math.floor(now / 1000);
        if (record.exp - iat < 30 * DAY_SECONDS) { record = { ...record, iat, exp: iat + BEARER_RECORD_SECONDS }; await tx.put(`cred:${record.cid}`, record); }
        charged = (await charge(tx, { id: `workload-${key}`, kind: 'workload_exchange', amount: price, detail: { policy, bearer: true } }, now)).charged;
      }
      await tx.put(`wljti:${key}`, { expires_at: Math.max(expires_at, now + MINUTE) });
      await this.scheduleWake(tx, Math.max(expires_at, now + MINUTE));
      if (p) await tx.put(policyKey(policy), { ...p, last_used_at: now, uses: (p.uses ?? 0) + 1 });
      return bearer ? { claimed: true, record: { cid: record.cid, device_id: record.device_id, device: record.device, status: record.status, exp: record.exp }, charged } : { claimed: true };
    });
  }
}
