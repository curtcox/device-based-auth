import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { scheduleCompaction } from './shared.js';

export const MAX_IDENTITIES = 20;
const identityKey = id => `idn:${id}`;

/**
 * Linked identities (STATUS B17 VX7, todo/vendor_integrations.md §4): a vendor account (a GitHub
 * user, an Entra user in a tenant, a Google account, a Claude or OpenAI user) proven to belong to
 * this account by that vendor's own sign-in. Matched by the vendor's immutable id, never by login
 * or email, which are kept only to show. The registry holds the global index that keeps one
 * identity on at most one account (src/services/identities.js). Mixed into AccountDO.
 */
export class AccountIdentities {
  visibleIdentity(r) {
    return { id: r.id, provider: r.provider, instance: r.instance, subject: r.subject, display: r.display, kind: r.kind, linked_at: r.linked_at, refreshed_at: r.refreshed_at ?? r.linked_at };
  }

  async op_list_identities() {
    return { items: [...(await this.storage.list({ prefix: 'idn:' })).values()].map(r => this.visibleIdentity(r)) };
  }

  /**
   * Link (or refresh the display of) an identity already claimed for this account in the registry.
   * Returns { identity, created }.
   */
  async op_link_identity({ identity, key }, now) {
    const result = await this.tx(async tx => {
      const all = [...(await tx.list({ prefix: 'idn:' })).values()];
      const existing = all.find(r => r.key === key);
      if (existing) {
        const refreshed = { ...existing, display: identity.display, refreshed_at: now };
        await tx.put(identityKey(existing.id), refreshed);
        return { identity: refreshed, created: false };
      }
      assert(all.length < MAX_IDENTITIES, 'too_many_identities', `An account can link at most ${MAX_IDENTITIES} identities`, 409);
      const record = { id: randomId('idl'), key, ...identity, linked_at: now };
      await tx.put(identityKey(record.id), record);
      await this.audit(tx, now, 'identity.linked', { identity: record.id, provider: record.provider, instance: record.instance, subject: record.subject });
      await scheduleCompaction(tx, now);
      return { identity: record, created: true };
    });
    // Takeover-sensitive: a linked identity can satisfy organisation requirements and group gates.
    if (result.created) await this.alert({ title: 'Account linked', body: `${describeIdentity(result.identity)} is now linked to this account.`, path: '#identities', tag: `idn-${result.identity.id}` }, now);
    return { ...this.visibleIdentity(result.identity), created: result.created };
  }

  /** Unlink one identity; returns its registry key so the caller can release the claim. */
  async op_unlink_identity({ id }, now) {
    let revoked = [];
    const record = await this.tx(async tx => {
      const r = await tx.get(identityKey(id));
      assert(r, 'not_found', 'Linked identity not found', 404);
      await tx.delete(identityKey(id));
      await this.audit(tx, now, 'identity.unlinked', { identity: id, provider: r.provider, instance: r.instance, subject: r.subject });
      revoked = await this.forgetIdentityMemberships(tx, id, now);
      // A credential showing sites this identity (require.subject) would now name someone else.
      for (const cred of (await tx.list({ prefix: 'cred:' })).values()) {
        if (!cred.revoked_at && cred.subject_identities?.includes(id) && await this.revokeOne(tx, cred, now, 'linked identity unlinked')) revoked.push(cred.cid);
      }
      return r;
    });
    await this.afterOffboarding(revoked, now);
    await this.alert({ title: 'Account unlinked', body: `${describeIdentity(record)} is no longer linked to this account.`, path: '#identities', tag: `idn-${id}` }, now);
    return { id, unlinked: true, key: record.key, revoked };
  }
}

function describeIdentity(r) {
  const shown = r.display?.login ?? r.display?.upn ?? r.display?.email ?? r.subject;
  return `${r.provider} ${shown}`;
}
