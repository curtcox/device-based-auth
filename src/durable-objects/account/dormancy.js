import { linkedSignIns, ownSignIn, withSignIns } from './provider-sign-ins.js';
import { readBalance } from '../ledger.js';
import { randomId } from '../../utils/ids.js';
import { rpc } from '../../utils/rpc.js';
import { emailHash } from '../../auth/tokens.js';
import { holdsMoney } from '../tally.js';
import { emailConfigured } from '../../services/email.js';
import { enrollmentTokenState } from './shared.js';
import { DAY, HOUR } from '../../utils/time.js';

/** A visit is written at most this often, so an active owner costs a row a month. */
export const VISIT_INTERVAL_MS = 30 * DAY;
/** Closing waits 12 months (D8) after the last visit that may have gone unwritten. */
export const DORMANT_AFTER_MS = 365 * DAY + VISIT_INTERVAL_MS;
export const DORMANT_NOTICE_MS = 30 * DAY;
/** How soon to look again at an idle account that something keeps open. */
const RECHECK_MS = 90 * DAY;

/** Off unless the operator turned it on (DORMANT_CLOSURE=on), which waits on legal review (D8). */
const dormantClosureOn = env => env.DORMANT_CLOSURE === 'on';

// Rows that keep nothing open: history, caches and sessions. Anything not named here or judged
// in keepsOpen() keeps the account open, so a new kind of record is safe until someone decides.
const INERT = ['profile', 'settings', 'compaction', 'recovery', 'push:subs', 'mail:digest', 'mailq:', 'acctev', 'acev:', 'audit:', 'receipt:', 'decision:', 'month:', 'usage:', 'code:', 'dashsess:', 'emailrec:', 'device:', 'idls:', 'tally:a:'];

/** Accounts that may close: a Clerk user's own, or made by paying with a device (task B9). */
const mayClose = profile => /^(user|acct)_/.test(profile.account) && !profile.never_opened;

/**
 * Does the sign-in an account began with still open it? Then closing it takes nothing from its owner
 * for good. Not so one made by paying, or whose sign-in opens another account now or is deleted.
 */
const signInReopens = profile => /^user_/.test(profile.account) && ownSignIn(profile);

/** How the owner keeps an account that is about to be closed. */
function howToKeep(profile) {
  if (signInReopens(profile)) return 'sign in before then.';
  if (profile.linked_to) return `get into it before then: with another way it still has, such as a recovery code, or by unlinking its Google or GitHub sign-in on the Account page of ${profile.linked_to}, which that sign-in opens now, and signing in with it again.`;
  return 'sign in before then (with a recovery code if you no longer have a signed-in device).';
}

/** Does this row mean someone or something still relies on the account? */
function keepsOpen(key, row, now) {
  if (key.startsWith('cred:')) return !row.revoked_at && row.exp * 1000 > now;
  if (key.startsWith('key:')) return !row.revoked_at;
  if (key.startsWith('etok:')) return enrollmentTokenState(row, now) === 'active';
  // Money recorded here before it moved to tally is the account's only record of it.
  if (key === 'balance') return (row.pre_tally_balance_microdollars || row.balance_microdollars || 0) > 0;
  if (key.startsWith('ledger:')) return row.amount_microdollars > 0;
  return !INERT.some(name => name.endsWith(':') ? key.startsWith(name) : key === name);
}

/**
 * Closing dormant accounts (D8): no money in the DBA allowance, nothing live, and no visit for 12
 * months, after a notice at least 30 days before. Mixed into AccountDO (account-do.js).
 *
 * A Clerk user's own account can be opened again while that sign-in is its own: it opens the same
 * account id, empty, and with it any money they hold in tally outside the DBA allowance. An account
 * without that way back (made by paying, or its sign-in was moved to another account or deleted)
 * closes only once tally says it holds no money at all, and keeps unused recovery codes, which could
 * open it again in case money still arrives, such as a transfer. Each keeps its linked sign-ins and
 * where its own one went, so that unlinking or deleting that one still reaches both accounts.
 *
 * Closing deletes the account's other records except revoked devices (a revoked key must never
 * come back without a recent sign-in) and a profile that says when it closed. An address verified
 * here is released, so that it can be used on another account.
 */
export class AccountDormancy {
  /** Record a dashboard visit (in op_init's transaction); it also cancels a closing notice. */
  async noteVisit(tx, profile, now) {
    if (!dormantClosureOn(this.env)) return profile;
    if (!profile.dormant_notice_at && !profile.closed_at && now - (profile.last_seen_at ?? 0) < VISIT_INTERVAL_MS) return profile;
    return this.reopen(tx, profile, now);
  }

  /** In use from `now`: no longer closed or about to be. Also how a recovery code opens a closed account. */
  async reopen(tx, profile, now) {
    const { dormant_notice_at: _noticed, closed_at: closed, release_email: _release, ...rest } = profile;
    const next = { ...rest, last_seen_at: now };
    await tx.put('profile', next);
    if (closed) await this.audit(tx, now, 'account.reopened', { closed_at: closed });
    await this.scheduleWake(tx, now + DORMANT_AFTER_MS - DORMANT_NOTICE_MS);
    return next;
  }

  /** The alarm's part: notify, then close. Returns when to look again, or null. */
  async checkDormancy(now) {
    if (!dormantClosureOn(this.env)) return null;
    const profile = await this.storage.get('profile');
    if (profile?.closed_at) return this.releaseEmail(profile, now);
    if (!profile || !mayClose(profile) || profile.account === this.env.OPERATOR_ACCOUNT) return null;
    if (!profile.last_seen_at) {
      // First look since this was turned on: the 12 months start now.
      await this.tx(async tx => { const current = await tx.get('profile'); if (!current.last_seen_at) await tx.put('profile', { ...current, last_seen_at: now }); });
      return now + DORMANT_AFTER_MS - DORMANT_NOTICE_MS;
    }
    const idleSince = await this.idleSince(profile, now);
    if (now < idleSince + DORMANT_AFTER_MS - DORMANT_NOTICE_MS) return idleSince + DORMANT_AFTER_MS - DORMANT_NOTICE_MS;
    if (await this.reliedOn(this.storage, now) || !(await this.emptyElsewhere(profile, now))) return now + RECHECK_MS;
    // A notice from before the account was last used says nothing about this idle spell.
    if (!profile.dormant_notice_at || profile.dormant_notice_at < idleSince) return this.giveDormantNotice(now);
    const closeAt = Math.max(idleSince + DORMANT_AFTER_MS, profile.dormant_notice_at + DORMANT_NOTICE_MS);
    if (now < closeAt) return closeAt;
    return (await this.closeDormant(profile, now)) ? this.releaseEmail(await this.storage.get('profile'), now) : now + RECHECK_MS;
  }

  /** The last visit, or the last moment a credential or key of the account still worked. */
  async idleSince(profile, now) {
    const ended = [profile.last_seen_at];
    for (const c of (await this.storage.list({ prefix: 'cred:' })).values()) ended.push(c.revoked_at ?? c.exp * 1000);
    for (const k of (await this.storage.list({ prefix: 'key:' })).values()) ended.push(k.revoked_at ?? now);
    return Math.max(...ended.filter(at => at <= now));
  }

  /** True when a record here keeps the account open, or the DBA allowance holds or owes money. */
  async reliedOn(storage, now) {
    for (const [key, row] of await storage.list({})) if (keepsOpen(key, row, now)) return true;
    const state = await readBalance(storage, now, { flush: false });
    return state.balance_microdollars !== 0 || state.held_microdollars !== 0;
  }

  /** Fresh from tally (not the last lease): no allowance, and no money at all unless its own sign-in could still reach it; and no audience is registered to it. */
  async emptyElsewhere(profile, now) {
    const { account } = profile;
    if (!(await this.meter().refresh(account)).ok) return false;
    if ((await readBalance(this.storage, now, { flush: false })).balance_microdollars !== 0) return false;
    if (!signInReopens(profile) && (await holdsMoney(this.env, account)) !== false) return false;
    return (await rpc(this.env.REGISTRY, 'global', 'list', { owner: account })).items.length === 0;
  }

  /** Tell every browser and the address on file, at the operator's expense: the account is empty. */
  async giveDormantNotice(now) {
    const closeAt = now + DORMANT_NOTICE_MS;
    const day = new Date(closeAt).toISOString().slice(0, 10);
    const title = 'Your account will be closed';
    const body = await this.tx(async tx => {
      const profile = await tx.get('profile');
      const text = `Your devicebasedauth.org account ${profile.account} has no balance and no live credentials, and has not been used for about a year. It will be closed, and its history deleted, on or after ${day}. To keep it, ${howToKeep(profile)}`;
      await tx.put('profile', { ...profile, dormant_notice_at: now });
      await this.audit(tx, now, 'account.dormant_notice', { close_after: closeAt });
      if (!profile.email || !emailConfigured(this.env)) return text;
      const id = randomId('mail', 10);
      await tx.put(`mailq:${new Date(now).toISOString()}:${id}`, { id, subject: title, text: `${text}\n\nSign in: ${this.env.APP_ORIGIN || ''}/app.html\n\n--\nThis notice about your account is free.`, at: now, send_at: now, attempts: 0 });
      await this.scheduleWake(tx, now);
      return text;
    });
    this.notify({ title, body, path: '#account', tag: 'dormant' }, now);
    return closeAt;
  }

  /** Delete the records, unless the profile (a visit, a sign-in moved) or a record changed since the checks. Returns whether it closed. */
  async closeDormant(checked, now) {
    const release = checked.email_source === 'verified' && checked.email ? await emailHash(checked.email) : null;
    return this.tx(async tx => {
      const profile = await tx.get('profile');
      if (JSON.stringify(profile) !== JSON.stringify(checked) || await this.reliedOn(tx, now)) return false;
      const { account, created_at, created_via, linked_to, sign_in_moved, sign_in_gone } = profile;
      const keepsCodes = !signInReopens(profile);
      const gone = [...await tx.list({})].filter(([key, row]) => key !== 'profile' && !(keepsCodes && key === 'recovery') && !(key.startsWith('device:') && row.revoked_at)).map(([key]) => key);
      for (let i = 0; i < gone.length; i += 128) await tx.delete(gone.slice(i, i + 128));
      await tx.put('profile', { account, created_at, closed_at: now, ...(created_via ? { created_via } : {}), ...(linked_to ? { linked_to } : {}), ...(sign_in_moved ? { sign_in_moved } : {}), ...(sign_in_gone ? { sign_in_gone } : {}), ...withSignIns({}, linkedSignIns(profile)), ...(release ? { release_email: release } : {}) });
      return true;
    });
  }

  /** Let another account use a closed one's verified address. Returns when to try again, or null. */
  async releaseEmail(profile, now) {
    if (!profile.release_email) return null;
    try { await rpc(this.env.REGISTRY, 'global', 'email-release', { hash: profile.release_email, account: profile.account }); }
    catch { return now + HOUR; }
    await this.tx(async tx => {
      const { release_email: _done, ...rest } = await tx.get('profile');
      await tx.put('profile', rest);
    });
    return null;
  }
}
