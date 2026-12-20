import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { actionMatches } from '../../../packages/verify/src/grants.js';
import { PAGE, scheduleCompaction, EXPIRED_VISIBLE_MS } from './shared.js';

export const HOME_RULE_LIMITS = Object.freeze({ rules: 50, devices: 50, actions: 20 });
const heldKey = (acct, cid) => `held:${acct}:${cid}`;
const ruleKey = audience => `hrule:${audience}`;

/** Do two action patterns ("ns:act", "ns:*" or "*") have an action in common? */
export function actionsOverlap(a, b) {
  if (a === '*' || b === '*') return true;
  return actionMatches(a, b) || actionMatches(b, a);
}

/**
 * Does this home rule cover a credential naming `aud` with grants for `actions`? A rule without
 * actions covers any credential naming its audience; with actions, only one granting any of them.
 */
export function ruleCovers(rule, aud, actions) {
  if (!aud.includes(rule.audience)) return false;
  if (!rule.actions) return true;
  return rule.actions.some(r => actions.some(a => actionsOverlap(r, a)));
}

/** The first rule that keeps device `dk` from accepting this credential, or null. */
export function refusingRule(rules, { dk, aud, actions }) {
  return rules.find(rule => ruleCovers(rule, aud, actions) && !rule.devices.includes(dk)) ?? null;
}

const visibleHeld = h => ({ acct: h.acct, cid: h.cid, dk: h.dk, name: h.name, aud: h.aud, actions: h.actions, issued_at: h.issued_at, exp: h.exp, ...(h.renewed_at ? { renewed_at: h.renewed_at } : {}) });
const visibleRule = r => ({ audience: r.audience, actions: r.actions, devices: r.devices, updated_at: r.updated_at });

/**
 * Optional owner links (spec/home-links.md, todo/device_principals.md DP1): in a device's home
 * account, the credentials its linked devices hold from other accounts ("held from others"), and
 * the home rules that say which of its devices may accept which audiences' grants from others.
 * A device that never linked is outside these, by design. Mixed into AccountDO (account-do.js).
 */
export class AccountHomeLinks {
  async homeRules(storage = this.storage) {
    return [...(await storage.list({ prefix: 'hrule:' })).values()];
  }

  /** Refuse a link the home rules forbid (before the issuing account charges anything). */
  async op_home_check({ dk, aud, actions }) {
    const rule = refusingRule(await this.homeRules(), { dk, aud, actions });
    assert(!rule, 'home_rule_refused', `This device's home account lets only some of its devices accept ${rule?.actions ? rule.actions.join(', ') + ' for ' : ''}${rule?.audience} from other accounts; ask its owner to add it (spec/home-links.md)`, 403, { audience: rule?.audience, dk });
    return { ok: true };
  }

  /**
   * Record a credential another account issued to one of this account's linked devices. Rechecks
   * the rules, which may have tightened since op_home_check: `refused` asks the issuer to revoke.
   */
  async op_held_add({ acct, cid, dk, name, aud, actions, exp }, now) {
    return this.tx(async tx => {
      if (refusingRule(await this.homeRules(tx), { dk, aud, actions })) return { refused: true };
      const before = await tx.get(heldKey(acct, cid));
      await tx.put(heldKey(acct, cid), { acct, cid, dk, name, aud, actions, exp, issued_at: before?.issued_at ?? now });
      if (!before) await this.audit(tx, now, 'held.added', { acct, cid, dk });
      await scheduleCompaction(tx, now);
      return { refused: false };
    });
  }

  /**
   * A held credential was renewed (`exp`, after the rules are checked again: a refusal stops the
   * renewal) or revoked (`revoked`: the entry goes).
   */
  async op_held_update({ acct, cid, dk, aud, actions, exp, revoked = false }, now) {
    return this.tx(async tx => {
      const held = await tx.get(heldKey(acct, cid));
      if (revoked) { if (held) await tx.delete(heldKey(acct, cid)); return { ok: true }; }
      const rule = refusingRule(await this.homeRules(tx), { dk, aud, actions });
      assert(!rule, 'home_rule_refused', `This device's home account no longer lets it accept ${rule?.audience} from other accounts, so the credential is not renewed`, 403, { audience: rule?.audience, dk });
      await tx.put(heldKey(acct, cid), { ...(held ?? { acct, cid, dk, name: null, aud, actions, issued_at: now }), exp, renewed_at: now });
      return { ok: true };
    });
  }

  /** GET /api/v1/held: newest-expiring last, a page at a time; expired entries show for 30 days. */
  async op_list_held({ cursor, dk } = {}, now) {
    const rows = await this.storage.list({ prefix: 'held:', ...(cursor ? { startAfter: cursor } : {}), limit: PAGE + 1 });
    const page = [...rows.entries()].slice(0, PAGE);
    const items = page.map(([, h]) => h).filter(h => (!dk || h.dk === dk) && h.exp * 1000 + EXPIRED_VISIBLE_MS > now).map(visibleHeld);
    return { items, next_cursor: rows.size > PAGE ? page.at(-1)[0] : null };
  }

  async op_get_held({ acct, cid }) {
    const held = await this.storage.get(heldKey(acct, cid));
    assert(held, 'not_found', 'This account has no linked device holding that credential', 404);
    return visibleHeld(held);
  }

  async op_list_home_rules() {
    return { items: (await this.homeRules()).map(visibleRule), limits: HOME_RULE_LIMITS };
  }

  /**
   * Set (or, with `rule` null, remove) the home rule for one audience, charging `price`
   * (trust_change). Answers the held credentials the rule now refuses, for the Worker to revoke.
   */
  async op_set_home_rule({ audience, rule, price, charge_id }, now) {
    return this.tx(async tx => {
      const before = await tx.get(ruleKey(audience));
      if (!rule) {
        assert(before, 'not_found', `No home rule for ${audience}`, 404);
        await tx.delete(ruleKey(audience));
        await this.audit(tx, now, 'home_rule.removed', { audience });
        return { removed: true, refused: [] };
      }
      if (!before) assert((await tx.list({ prefix: 'hrule:' })).size < HOME_RULE_LIMITS.rules, 'too_many_rules', `An account can have at most ${HOME_RULE_LIMITS.rules} home rules`, 409);
      const paid = await charge(tx, { id: charge_id, kind: 'trust_change', amount: price, detail: { home_rule: audience } }, now);
      const next = { audience, actions: rule.actions, devices: rule.devices, updated_at: now };
      await tx.put(ruleKey(audience), next);
      await this.audit(tx, now, 'home_rule.set', { audience, actions: rule.actions, devices: rule.devices.length });
      await scheduleCompaction(tx, now);
      const refused = [...(await tx.list({ prefix: 'held:' })).values()]
        .filter(h => h.exp * 1000 > now && refusingRule([next], h))
        .map(h => ({ acct: h.acct, cid: h.cid, dk: h.dk }));
      return { rule: visibleRule(next), refused, charged: paid.charged, balance_microdollars: paid.balance_microdollars };
    });
  }
}
