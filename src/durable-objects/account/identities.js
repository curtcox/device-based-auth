import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { scheduleCompaction } from './shared.js';

export const MAX_IDENTITIES = 20;
const identityKey = id => `idn:${id}`;
const linkStateKey = state => `idls:${state}`;
const MAX_LINK_STATES = 5;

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

  /**
   * Keep a vendor sign-in's state (src/services/identity-signin.js) until it is taken or expires.
   * At most five at once: expired ones are dropped, and the oldest live one gives way.
   */
  async op_identity_link_start({ state, record }, now) {
    await this.tx(async tx => {
      const pending = [...(await tx.list({ prefix: 'idls:' })).entries()].sort((a, b) => a[1].expires_at - b[1].expires_at);
      const stale = pending.filter(([, r]) => r.expires_at <= now);
      const live = pending.filter(([, r]) => r.expires_at > now);
      for (const [key] of [...stale, ...live.slice(0, Math.max(0, live.length - MAX_LINK_STATES + 1))]) await tx.delete(key);
      await tx.put(linkStateKey(state), record);
    });
    return { ok: true };
  }

  /** Take a sign-in's state once; unknown, used or expired is 400 invalid_state. */
  async op_identity_link_take({ state }, now) {
    const record = await this.tx(async tx => {
      const r = await tx.get(linkStateKey(state));
      if (r) await tx.delete(linkStateKey(state));
      return r;
    });
    assert(record && record.expires_at > now, 'invalid_state', 'This sign-in was not started here, was already used, or took longer than ten minutes; start the link again', 400);
    return record;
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
