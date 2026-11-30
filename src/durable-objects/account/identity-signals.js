import { credentialRequirements } from './memberships.js';

/** How many recent signal ids an identity keeps, to answer a redelivered event once. */
export const SIGNALS_KEPT = 32;
const identityKey = id => `idn:${id}`;

/**
 * Security signals about a linked identity (STATUS B17 VX7, the shared SSF receiver,
 * src/services/ssf.js): a vendor saying its user's sessions were revoked, their credentials must
 * change, or the account was disabled. Mixed into AccountDO.
 *
 * - `refresh` (sessions or tokens revoked, credential change required): the identity's membership
 *   records stop counting now, so online decisions and new confirmations wait for an adapter to
 *   re-check them, and credentials that may hold an `orgs: true` confirmation must confirm again
 *   before they renew or exchange (a signed confirmation stays valid offline until its `exp`).
 *   Nothing is revoked: a vendor session ending says nothing about the device.
 * - `disabled` (account disabled or purged, e.g. hijacked): the identity's memberships go, which
 *   offboards, and every credential carrying it (`require.subject`) is revoked; the owner is told.
 * - `enabled`: recorded only; memberships come back as adapters report them.
 */
export class AccountIdentitySignals {
  async op_identity_signal({ key, signal, jti, event, reason }, now) {
    let revoked = [];
    const result = await this.tx(async tx => {
      const identity = [...(await tx.list({ prefix: 'idn:' })).values()].find(i => i.key === key);
      if (!identity) return { applied: false, reason: 'not_linked' };
      const seen = identity.signals ?? [];
      if (seen.some(s => s.jti === jti)) return { applied: false, reason: 'duplicate' };
      await tx.put(identityKey(identity.id), { ...identity, signals: [...seen, { jti, signal, event, at: now }].slice(-SIGNALS_KEPT), last_signal_at: now });
      await this.audit(tx, now, `identity.signal.${signal}`, { identity: identity.id, provider: identity.provider, event, ...(reason ? { reason } : {}) });
      if (signal === 'refresh') return { applied: true, ...(await this.refreshIdentity(tx, identity, now)) };
      if (signal === 'disabled') {
        revoked = await this.forgetIdentityMemberships(tx, identity.id, now);
        for (const cred of (await tx.list({ prefix: 'cred:' })).values()) {
          if (!cred.revoked_at && cred.subject_identities?.includes(identity.id) && await this.revokeOne(tx, cred, now, 'linked account disabled by its vendor')) revoked.push(cred.cid);
        }
        return { applied: true, identity };
      }
      return { applied: true };
    });
    if (signal === 'disabled' && result.identity) {
      await this.afterOffboarding(revoked, now);
      await this.alert({ title: 'Linked account disabled', body: `${result.identity.provider} reported that a linked account was disabled${reason ? ` (${reason})` : ''}; credentials relying on it were revoked.`, path: '#identities', tag: `idn-signal-${result.identity.id}` }, now);
    }
    const { identity: _identity, ...answer } = result;
    return { ...answer, revoked };
  }

  /** Expire an identity's memberships now and require fresh confirmations of credentials that used them. */
  async refreshIdentity(tx, identity, now) {
    let expired = 0; let unconfirmed = 0;
    for (const [k, r] of await tx.list({ prefix: 'mbr:' })) {
      if (r.identity !== identity.id || r.expires_at <= now) continue;
      await tx.put(k, { ...r, expires_at: now }); expired++;
    }
    for (const cred of (await tx.list({ prefix: 'cred:' })).values()) {
      if (cred.revoked_at || !cred.confirmed_orgs || !(cred.confirmed_until > now)) continue;
      if (!credentialRequirements(cred).some(q => q.provider === identity.requirement)) continue;
      await tx.put(`cred:${cred.cid}`, { ...cred, confirmed_until: now }); unconfirmed++;
    }
    return { expired, unconfirmed };
  }
}
