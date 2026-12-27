import { connectedRecord } from './connector-records.js';
import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { randomId } from '../../utils/ids.js';
import { CLOCK_SKEW } from '../../../packages/verify/src/credential.js';
import { SECOND } from '../../utils/time.js';

const MAX_ASSERTION_ISSUERS = 5;
const issuerKey = id => `asi:${id}`;

/**
 * Enterprise Managed Auth issuers (task B17 VX6, todo/anthropic_integration.md §10, AN10): an
 * issuer of ID-JAG assertions (Claude's `https://identity.anthropic.com/issuers/<id>`, or the
 * owner's own IdP) this account trusts to say "this user is you" to clients it already connected.
 * The registry keeps each issuer on one account. Assertions are matched by the account's verified
 * email, single use by `jti` (`jagjti:` rows, pruned when the assertion expires). Mixed into
 * AccountDO.
 */
export class AccountAssertionIssuers {
  visibleIssuer(r) {
    return { id: r.id, issuer: r.issuer, kind: r.kind, created_at: r.created_at };
  }

  async op_list_assertion_issuers() {
    return { items: [...(await this.storage.list({ prefix: 'asi:' })).values()].map(r => this.visibleIssuer(r)) };
  }

  /**
   * Register an issuer already claimed for this account in the registry; charges trust_change.
   * `only` makes it the one trusted issuer (Claude's setup); `replaced` lists the ones that stopped
   * being trusted, whose registry claims the caller releases.
   */
  async op_add_assertion_issuer({ issuer, kind, price, only = false }, now) {
    const result = await this.tx(async tx => {
      const all = [...(await tx.list({ prefix: 'asi:' })).values()];
      const existing = all.find(r => r.issuer === issuer);
      const others = only ? all.filter(r => r.issuer !== issuer) : [];
      const replaced = others.map(r => r.issuer);
      // Two deletes each, here and in the registry, which each one's own trust_change prepaid; one audit row for all.
      for (const r of others) await tx.delete(issuerKey(r.id));
      const detail = { kind, ...(replaced.length ? { replaced } : {}) };
      if (existing) {
        if (replaced.length) await this.audit(tx, now, 'assertion_issuer.kept', { issuer: existing.id, url: issuer, ...detail });
        return { record: existing, charged: 0, created: false, replaced };
      }
      assert(all.length - others.length < MAX_ASSERTION_ISSUERS, 'too_many_issuers', `An account can trust at most ${MAX_ASSERTION_ISSUERS} assertion issuers`, 409);
      const record = { id: randomId('asi'), issuer, kind, created_at: now };
      const paid = await charge(tx, { id: `asi-${record.id}`, kind: 'trust_change', amount: price, detail: { issuer: record.id, kind } }, now);
      await tx.put(issuerKey(record.id), record);
      await this.audit(tx, now, 'assertion_issuer.added', { issuer: record.id, url: issuer, ...detail });
      return { record, charged: paid.charged, created: true, replaced };
    });
    // Takeover-sensitive: the issuer can connect this account's clients without a consent screen.
    if (result.created) await this.alert({ title: 'Sign-in issuer trusted', body: `${issuer} can now connect your already-connected AI clients for you.${result.replaced.length ? ` It replaced ${result.replaced.join(', ')}.` : ''}`, path: '#issuers', tag: `asi-${result.record.id}` }, now);
    return { ...this.visibleIssuer(result.record), created: result.created, replaced: result.replaced, cost_microdollars: result.charged };
  }

  /** Stop trusting one issuer; returns its URL so the caller can release the registry claim. */
  async op_delete_assertion_issuer({ id }, now) {
    return this.tx(async tx => {
      const r = await tx.get(issuerKey(id));
      assert(r, 'not_found', 'Assertion issuer not found', 404);
      await tx.delete(issuerKey(id));
      await this.audit(tx, now, 'assertion_issuer.removed', { issuer: id, url: r.issuer });
      return { id, removed: true, issuer: r.issuer };
    });
  }

  /**
   * A verified ID-JAG from `issuer` for `email` asks for the client's connector token on `site`:
   * the issuer must be registered here, the email must be the account's verified address, the
   * assertion unused, and the client's live record must already reach the site. Charges
   * identity_exchange. Returns { record, charged }.
   */
  async op_jag_exchange({ issuer, email, jti_key: key, expires_at, client, site, price }, now) {
    return this.tx(async tx => {
      const trusted = [...(await tx.list({ prefix: 'asi:' })).values()].some(r => r.issuer === issuer);
      assert(trusted, 'untrusted_issuer', 'This account does not trust that issuer', 400);
      const profile = await tx.get('profile');
      assert(typeof profile?.email === 'string' && typeof email === 'string' && profile.email.toLowerCase() === email.toLowerCase(), 'email_mismatch', 'The assertion\'s email is not this account\'s verified address', 400);
      assert(!(await tx.get(`jagjti:${key}`)), 'assertion_replayed', 'This assertion was already used', 400);
      const record = await connectedRecord(tx, client, site, now);
      const paid = await charge(tx, { kind: 'identity_exchange', amount: price, aggregate: true }, now);
      // Remembered for as long as the assertion could still be accepted, the allowed clock skew included.
      const until = Math.max(expires_at, now) + CLOCK_SKEW * SECOND;
      await tx.put(`jagjti:${key}`, { expires_at: until });
      await this.scheduleWake(tx, until);
      return { record, charged: paid.charged };
    });
  }
}
