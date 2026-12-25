import { assert } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { readBalance } from '../ledger.js';
import { gateActive } from '../gates.js';
import { RECOVERY_KINDS } from './recovery.js';
import { dashboardState } from './shared.js';
import { linkedSignIns, ownSignIn } from './provider-sign-ins.js';

/** Site names told to someone moving a sign-in; the count covers the rest. */
const SITES_NAMED = 20;

const opensDashboard = (cred, now) => !cred.revoked_at && cred.exp * 1000 > now && cred.grants?.some(g => g.actions?.includes('dba:session'));

/**
 * The account a Google or GitHub sign-in began with, once that sign-in opens another one
 * (^md-link-used-signin, done/link_used_signin.md). Only the sign-in moves: this account keeps its
 * money, credentials and sites, remembers where the sign-in went (`linked_to`; `sign_in_moved` when
 * there was something to leave), and gets it back when it is unlinked there. Mixed into AccountDO
 * (account-do.js): `this` is the account's Durable Object.
 */
export class AccountMovedSignIn {
  /** The ways the owner of an account with this profile can get in, each counted; `without`: a device that does not count. */
  async waysIn(storage, profile, now, { without = null } = {}) {
    const gates = [...(await storage.list({ prefix: 'gate:' })).values()];
    const creds = [...(await storage.list({ prefix: 'cred:' })).values()];
    return {
      sign_ins: linkedSignIns(profile).length + (ownSignIn(profile) ? 1 : 0),
      dashboard_devices: creds.filter(c => c.device_id !== without && opensDashboard(c, now)).length,
      recovery_codes: (await storage.get('recovery'))?.hashes?.length ?? 0,
      recovery_gates: gates.filter(g => gateActive(g) && RECOVERY_KINDS.includes(g.kind) && !(without && g.device_id === without)).length,
      verified_email: profile.email_source === 'verified' && !!profile.email
    };
  }

  /** Can the owner of an account with this profile get in? */
  async otherWayIn(storage, profile, now) { return Object.values(await this.waysIn(storage, profile, now)).some(Boolean); }

  /**
   * What the sign-in this account began with would leave here if it opened `for_account` instead.
   * `state`: 'unused' (nothing was ever here, or it moved there already: a retry after Clerk
   * failed), 'linked' (it opens a third account) or 'used'. For a used one: `held` when the
   * dashboard's own sign-in gate or network rule does not let this session in, `empty` when
   * nothing here matters any more, and `leaves`, what its owner is told.
   */
  async op_clerk_own_account({ account, for_account, session, addr }, now) {
    const { storage } = this;
    const profile = await storage.get('profile');
    if (!profile || profile.linked_to === for_account) return { state: 'unused' };
    if (profile.linked_to) return { state: 'linked' };
    const any = async prefix => (await storage.list({ prefix, limit: 1 })).size > 0;
    const relied = await this.reliedOn(storage, now);
    if (!relied && !(await any('ledger:')) && !(await any('cred:')) && !(await any('key:'))) return { state: 'unused' };
    const held = await dashboardState(storage, session, now) === 'locked' || await this.dashboardNet(storage, session, addr, now) === 'denied';
    if (held) return { state: 'used', held };
    const moved = { ...profile, linked_to: for_account };
    return { state: 'used', held, empty: !relied && await this.emptyElsewhere(moved, now), leaves: await this.leftHere(account, moved, now) };
  }

  /** What stays in this account, in its owner's terms, and how they can still open it. */
  async leftHere(account, profile, now) {
    const live = [...(await this.storage.list({ prefix: 'cred:' })).values()].filter(c => !c.revoked_at && c.exp * 1000 > now);
    const keys = [...(await this.storage.list({ prefix: 'key:' })).values()].filter(k => !k.revoked_at);
    const sites = (await rpc(this.env.REGISTRY, 'global', 'list', { owner: account })).items.map(site => site.name);
    return {
      account,
      balance_microdollars: (await readBalance(this.storage, now, { flush: false })).balance_microdollars,
      devices: new Set(live.map(c => c.device_id)).size,
      keys: keys.length,
      sites: { count: sites.length, names: sites.slice(0, SITES_NAMED) },
      ways_in: await this.waysIn(this.storage, profile, now)
    };
  }

  /**
   * Remember that this account's own sign-in opens `linked_to`. `leaving`: something stays here,
   * so its owner must be able to get in without that sign-in, and is told; not asked of an account
   * that is `empty`. That is a visit too: it does not close (dormancy.js) soon after they were told
   * that what is here stays.
   */
  async op_clerk_mark_linked({ account, linked_to, leaving = false, empty = false }, now) {
    await this.tx(async tx => {
      const profile = (await tx.get('profile')) || { account, created_at: now, never_opened: true };
      const next = { ...profile, linked_to, ...(leaving ? { sign_in_moved: true } : {}) };
      assert(!leaving || empty || await this.otherWayIn(tx, next, now), 'other_account_needs_way_in', 'Moving that sign-in would leave no way into the account it opens now', 409);
      await tx.put('profile', next);
      if (!leaving) return;
      await this.audit(tx, now, 'account.sign_in_moved', { to: linked_to });
      await this.noteVisit(tx, next, now);
    });
    if (leaving) await this.alert({ title: 'Your sign-in now opens another account', body: `The Google or GitHub sign-in this account began with now opens ${linked_to}. This account keeps its balance, devices and sites, and opens with its other ways in. To bring the sign-in back, unlink it on the Account page of ${linked_to}. If that was not you, secure your Google or GitHub account and this one.`, path: '#account', tag: `sign-in-moved-${now}` }, now);
    return { ok: true };
  }

  /**
   * This account's own sign-in no longer opens `from`. Forgotten, so that it opens this account
   * again, or can be linked to another one later.
   */
  async op_clerk_unmark_linked({ from }, now) {
    const returned = await this.tx(async tx => {
      const profile = await tx.get('profile');
      if (!profile || profile.linked_to !== from) return false;
      const { linked_to: _gone, sign_in_moved: moved, ...rest } = profile;
      // Only the link made this record: without it the sign-in has no account, as before.
      if (profile.never_opened) { await tx.delete('profile'); return false; }
      await tx.put('profile', rest);
      if (moved) await this.audit(tx, now, 'account.sign_in_returned', { from });
      return !!moved;
    });
    if (returned) await this.alert({ title: 'Your sign-in opens this account again', body: `The Google or GitHub sign-in this account began with was unlinked from ${from}, so it opens this account again.`, path: '#account', tag: `sign-in-returned-${now}` }, now);
    return { ok: true };
  }
}
