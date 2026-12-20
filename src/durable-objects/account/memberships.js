import { assert } from '../../utils/errors.js';
import { orgRequirements, membershipSatisfies } from '../../../packages/verify/src/org-requirements.js';
import { DAY_SECONDS } from '../../utils/time.js';

/** Bounds on what an adapter may report. */
export const MEMBERSHIP_LIMITS = Object.freeze({ maxTtlS: 30 * DAY_SECONDS, defaultTtlS: DAY_SECONDS, records: 500 });
const recordKey = r => `mbr:${r.provider}|${r.org}|${r.group ?? ''}|${r.role ?? ''}`;

/** Every organisation requirement of a credential's grants. */
export const credentialRequirements = cred => (Array.isArray(cred?.grants) ? cred.grants : []).flatMap(g => orgRequirements(g?.require));

/**
 * The membership cache (task B17 VX7, spec/evaluation.md §3.6a): what this account's linked
 * identities are members of, as vendor adapters report it (GitHub org and team events, Graph group
 * subscriptions, Google Directory checks, Claude and OpenAI sign-in freshness). Each record is
 * `{ provider, org, group?, role?, member, identity, source, as_of, expires_at }` and counts only
 * until `expires_at`: adapters that learn of changes by events still re-check within it. Losing a
 * membership offboards (offboard below). Mixed into AccountDO.
 */
export class AccountMemberships {
  /** Live records matching any of these requirements (for /authorize's context.memberships). */
  async op_memberships_for({ requirements }, now) {
    const records = await this.liveMemberships(this.storage, now);
    return { memberships: records.filter(r => requirements.some(q => q.provider === r.provider && q.org === r.org)).map(visibleMembership) };
  }

  async op_list_memberships(_args, now) {
    return { items: (await this.liveMemberships(this.storage, now, { all: true })).map(r => ({ ...visibleMembership(r), live: r.member && r.expires_at > now })) };
  }

  /**
   * Record one membership fact for a linked identity (found by its registry key; the caller has
   * resolved the account from it). Free: adapters run on DBA's side.
   */
  async op_membership_set({ identity_key: key, record }, now) {
    const revoked = await this.tx(async tx => {
      const identity = [...(await tx.list({ prefix: 'idn:' })).values()].find(i => i.key === key);
      assert(identity, 'identity_not_linked', 'That vendor identity is not linked to this account', 404);
      assert(identity.requirement === record.provider, 'invalid_membership', `A ${identity.provider} identity cannot hold ${record.provider} memberships`);
      const ttl = record.ttl_s ?? MEMBERSHIP_LIMITS.defaultTtlS;
      const stored = { provider: record.provider, org: record.org, ...(record.group ? { group: record.group } : {}), ...(record.role ? { role: record.role } : {}), member: record.member, identity: identity.id, source: record.source, as_of: now, expires_at: now + ttl * 1000 };
      // One record per identity and group: a role change replaces the record under the old role.
      const all = await tx.list({ prefix: 'mbr:' });
      const [oldKey, previous] = [...all].find(([, r]) => r.identity === identity.id && r.provider === stored.provider && r.org === stored.org && (r.group ?? null) === (stored.group ?? null)) ?? [];
      if (!previous) assert(all.size < MEMBERSHIP_LIMITS.records, 'too_many_memberships', 'Membership cache is full', 409);
      if (oldKey && oldKey !== recordKey(stored)) await tx.delete(oldKey);
      await tx.put(recordKey(stored), stored);
      const lost = previous?.member && previous.expires_at > now && (!stored.member || (previous.role !== undefined && previous.role !== stored.role));
      if (lost) {
        await this.audit(tx, now, 'membership.lost', { provider: stored.provider, org: stored.org, group: stored.group, role: stored.role, source: stored.source });
        return this.offboard(tx, now);
      }
      if (!previous?.member && stored.member) await this.audit(tx, now, 'membership.gained', { provider: stored.provider, org: stored.org, group: stored.group, role: stored.role, source: stored.source });
      return [];
    });
    await this.afterOffboarding(revoked, now);
    return { recorded: true, revoked };
  }

  /** An identity was unlinked: its memberships go, which may offboard. */
  async forgetIdentityMemberships(tx, identityId, now) {
    let lost = false;
    for (const [k, r] of await tx.list({ prefix: 'mbr:' })) if (r.identity === identityId) { await tx.delete(k); lost ||= r.member; }
    return lost ? this.offboard(tx, now) : [];
  }

  async liveMemberships(storage, now, { all = false } = {}) {
    return [...(await storage.list({ prefix: 'mbr:' })).values()].filter(r => all || (r.member && r.expires_at > now));
  }

  /** Do the live memberships meet every organisation requirement of this credential? */
  async orgsHold(tx, cred, now) {
    const required = credentialRequirements(cred);
    if (!required.length) return false;
    const live = await this.liveMemberships(tx, now);
    return required.every(q => live.some(r => membershipSatisfies(r, q)));
  }

  /**
   * Offboarding: a credential whose organisation requirements no longer hold, and whose device may
   * hold a confirmation saying they did (`orgs: true`, which offline verifiers accept until it
   * expires), is revoked. Online-only uses need nothing: /authorize reads the cache each time.
   */
  async offboard(tx, now) {
    const revoked = [];
    for (const cred of (await tx.list({ prefix: 'cred:' })).values()) {
      if (cred.revoked_at || !cred.confirmed_orgs || !credentialRequirements(cred).length) continue;
      if (await this.orgsHold(tx, cred, now)) continue;
      if (await this.revokeOne(tx, cred, now, 'organisation membership ended')) revoked.push(cred.cid);
    }
    return revoked;
  }

  async afterOffboarding(revoked, now) {
    if (!revoked.length) return;
    await this.deliverOutbox(now, { send: false });
    await this.alert({ title: 'Credentials revoked: linked account changed', body: `${revoked.length} credential${revoked.length > 1 ? 's' : ''} relying on a linked account ${revoked.length > 1 ? 'were' : 'was'} revoked because that account is no longer a member of its organisation or was unlinked.`, path: '#credentials', tag: 'offboarding' }, now);
  }
}

const visibleMembership = r => ({ provider: r.provider, org: r.org, ...(r.group ? { group: r.group } : {}), ...(r.role ? { role: r.role } : {}), member: r.member, source: r.source, as_of: r.as_of, expires_at: r.expires_at });
