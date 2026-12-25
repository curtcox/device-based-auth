import { assert } from '../../utils/errors.js';
import { readBalance } from '../ledger.js';
import { gateActive } from '../gates.js';
import { RECOVERY_KINDS } from './recovery.js';
import { anySignIn, linkedSignIns, opensFor, ownSignIn, withoutEmailOf, withSignIns } from './provider-sign-ins.js';
import { LINKED_SIGN_INS } from '../../utils/limits.js';

/**
 * Google and GitHub sign-ins (Clerk users) linked to an account, and an account that stops using
 * Clerk (done/clerk_free_accounts.md §3.6, task B9, ^md-several-signins). The profile lists those
 * whose sessions may act as this account; the middleware checks it on every such session, so a
 * stale or forged `dba_account` claim is refused. A Clerk user's own (empty) account remembers
 * `linked_to`, so deleting the Clerk user reaches the account it was linked to. Mixed into
 * AccountDO (account-do.js): `this` is the account's Durable Object.
 */
export class AccountClerkLink {
  /**
   * Does this (Clerk user's own) account hold anything: money, credentials, or a link to an
   * account other than `for_account` (a link to it is a retry after Clerk failed)?
   */
  async op_clerk_history({ for_account }) {
    const profile = await this.storage.get('profile');
    if (!profile) return { has_history: false };
    // Money in its DBA allowance (tally) counts as history.
    const balance = (await readBalance(this.storage, Date.now(), { flush: false })).balance_microdollars;
    const any = async prefix => (await this.storage.list({ prefix, limit: 1 })).size > 0;
    return { has_history: balance > 0 || (!!profile.linked_to && profile.linked_to !== for_account) || await any('ledger:') || await any('cred:') || await any('key:') };
  }

  /** Let Clerk user `sub` sign in to this account. */
  async op_clerk_link({ sub }, now) {
    await this.tx(async tx => {
      const profile = await tx.get('profile');
      assert(profile, 'not_found', 'Account not found', 404);
      if (opensFor(profile, sub)) return;
      const linked = linkedSignIns(profile);
      assert(linked.length < LINKED_SIGN_INS, 'too_many_sign_ins', `An account may have ${LINKED_SIGN_INS} linked sign-ins; unlink one first`, 409);
      await tx.put('profile', withSignIns(profile, [...linked, { sub, linked_at: now }]));
      await this.audit(tx, now, 'account.clerk_linked', { sign_in: sub });
    });
    await this.alert({ title: 'A sign-in was linked to your account', body: 'A Google or GitHub sign-in can now open your account. If that was not you, unlink it on the Account page.', path: '#account', tag: `clerk-linked-${now}` }, now);
    return { linked: true };
  }

  /** The sign-ins that open this account; `own`: the one it began with. */
  async op_clerk_sign_ins() {
    const profile = await this.storage.get('profile');
    return { items: [...(ownSignIn(profile) ? [{ sub: profile.account, own: true, linked_at: profile.created_at }] : []), ...linkedSignIns(profile).map(s => ({ sub: s.sub, own: false, linked_at: s.linked_at ?? null }))] };
  }

  /** On a Clerk user's own account: remember which account its sign-in opens. */
  async op_clerk_mark_linked({ account, linked_to }, now) {
    await this.tx(async tx => {
      const profile = (await tx.get('profile')) || { account, created_at: now, never_opened: true };
      await tx.put('profile', { ...profile, linked_to });
    });
    return { ok: true };
  }

  /**
   * On a Clerk user's own account: its sign-in no longer opens `from`. Forgotten, so the sign-in
   * can be linked to another account later (op_clerk_history counts a link elsewhere as history).
   */
  async op_clerk_unmark_linked({ from }) {
    await this.tx(async tx => {
      const profile = await tx.get('profile');
      if (!profile || profile.linked_to !== from) return;
      const { linked_to: _gone, ...rest } = profile;
      // Only the link made this record: without it the sign-in has no account, as before.
      await (profile.never_opened ? tx.delete('profile') : tx.put('profile', rest));
    });
    return { ok: true };
  }

  /**
   * Stop letting a linked Clerk user sign in (`sub`; without it, the only one). Refused unless the
   * owner keeps another way in: another sign-in, a live dashboard device, recovery codes, a passkey
   * or device gate, or an address verified here. `email_from`: a sign-in left whose address may
   * take the place of one that went with it.
   */
  async op_clerk_unlink({ sub: named }, now) {
    const result = await this.tx(async tx => {
      const profile = await tx.get('profile');
      const linked = linkedSignIns(profile);
      assert(named !== undefined || linked.length < 2, 'sign_in_required', 'This account has several linked sign-ins: say which one to unlink', 400);
      const sub = named ?? linked[0]?.sub;
      assert(opensFor(profile, sub), 'not_linked', 'That sign-in is not linked to this account', 409);
      const next = withSignIns(withoutEmailOf(profile, sub), linked.filter(s => s.sub !== sub));
      assert(await this.otherWayIn(tx, next, now), 'no_other_way_in', 'Unlinking would leave no way into this account: add another sign-in, a dashboard device, recovery codes, a passkey or a verified email address first', 409);
      await tx.put('profile', next);
      await this.audit(tx, now, 'account.clerk_unlinked', { sign_in: sub });
      return { sub, left: linked.length - 1, email_from: next.email ? null : ownSignIn(next) ? next.account : linkedSignIns(next)[0]?.sub ?? null };
    });
    await this.alert({ title: 'A sign-in was unlinked from your account', body: 'That Google or GitHub sign-in no longer opens your account.', path: '#account', tag: `clerk-unlinked-${now}` }, now);
    return result;
  }

  /** Can the owner of an account with this profile get in? */
  async otherWayIn(tx, profile, now) {
    if (anySignIn(profile)) return true;
    if (((await tx.get('recovery'))?.hashes?.length ?? 0) > 0) return true;
    if (profile.email_source === 'verified' && profile.email) return true;
    if ([...(await tx.list({ prefix: 'gate:' })).values()].some(g => gateActive(g) && RECOVERY_KINDS.includes(g.kind))) return true;
    return [...(await tx.list({ prefix: 'cred:' })).values()].some(c => !c.revoked_at && c.exp * 1000 > now && c.grants?.some(g => g.actions?.includes('dba:session')));
  }

  /**
   * Clerk deleted user `sub`: never close the account; forget the link and an address that came
   * from Clerk. Returns the account its sign-in was linked to, if any, to tell it too.
   */
  async op_clerk_gone({ sub }, now) {
    return this.tx(async tx => {
      const profile = await tx.get('profile');
      const own = profile?.account === sub;
      if (!own && !opensFor(profile, sub)) return { linked_to: null };
      const next = withSignIns(withoutEmailOf(profile, sub), linkedSignIns(profile).filter(s => s.sub !== sub));
      await tx.put('profile', { ...next, ...(own ? { sign_in_gone: true } : {}) });
      await this.audit(tx, now, 'account.clerk_removed', { sign_in: sub });
      return { linked_to: own ? profile.linked_to ?? null : null };
    });
  }
}
