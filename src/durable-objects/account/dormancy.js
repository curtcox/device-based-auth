import { readBalance } from '../ledger.js';
import { randomId } from '../../utils/ids.js';
import { rpc } from '../../utils/rpc.js';
import { emailConfigured } from '../../services/email.js';
import { enrollmentTokenState } from './shared.js';

const DAY = 86400000;
/** A visit is written at most this often, so an active owner costs a row a month. */
export const VISIT_INTERVAL_MS = 30 * DAY;
/** Closing waits 12 months (D8) after the last visit that may have gone unwritten. */
export const DORMANT_AFTER_MS = 365 * DAY + VISIT_INTERVAL_MS;
export const DORMANT_NOTICE_MS = 30 * DAY;
/** How soon to look again at an idle account that something keeps open. */
const RECHECK_MS = 90 * DAY;

/** Off unless the operator turned it on (DORMANT_CLOSURE=on), which waits on legal review (D8). */
export const dormantClosureOn = env => env.DORMANT_CLOSURE === 'on';

// Rows that keep nothing open: history, caches and sessions. Anything not named here or judged
// in keepsOpen() keeps the account open, so a new kind of record is safe until someone decides.
const INERT = ['profile', 'settings', 'compaction', 'recovery', 'push:subs', 'mail:digest', 'mailq:', 'audit:', 'receipt:', 'decision:', 'month:', 'usage:', 'code:', 'dashsess:', 'emailrec:', 'device:', 'idls:', 'tally:a:'];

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
 * Only Clerk users' own accounts close. The same sign-in always opens the same account id, so the
 * owner can come back, to an empty account, and can still reach money they hold in tally, which
 * DBA cannot see. An account made by paying with a device has no such way back: closing it could
 * strand that money, so it stays open.
 *
 * Closing deletes the account's records except revoked devices (a revoked key must never come
 * back without a recent sign-in) and a profile that says when it closed.
 */
export class AccountDormancy {
  /** Record a dashboard visit (in op_init's transaction); it also cancels a closing notice. */
  async noteVisit(tx, profile, now) {
    if (!dormantClosureOn(this.env)) return profile;
    const { dormant_notice_at: noticed, closed_at: closed, ...rest } = profile;
    if (!noticed && !closed && now - (profile.last_seen_at ?? 0) < VISIT_INTERVAL_MS) return profile;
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
    if (!profile || profile.closed_at || !/^user_/.test(profile.account) || profile.linked_to || profile.account === this.env.OPERATOR_ACCOUNT) return null;
    if (!profile.last_seen_at) {
      // First look since this was turned on: the 12 months start now.
      await this.tx(async tx => { const current = await tx.get('profile'); if (!current.last_seen_at) await tx.put('profile', { ...current, last_seen_at: now }); });
      return now + DORMANT_AFTER_MS - DORMANT_NOTICE_MS;
    }
    const idleSince = await this.idleSince(profile, now);
    if (now < idleSince + DORMANT_AFTER_MS - DORMANT_NOTICE_MS) return idleSince + DORMANT_AFTER_MS - DORMANT_NOTICE_MS;
    if (await this.reliedOn(this.storage, now) || !(await this.emptyElsewhere(profile.account, now))) return now + RECHECK_MS;
    // A notice from before the account was last used says nothing about this idle spell.
    if (!profile.dormant_notice_at || profile.dormant_notice_at < idleSince) return this.giveDormantNotice(now);
    const closeAt = Math.max(idleSince + DORMANT_AFTER_MS, profile.dormant_notice_at + DORMANT_NOTICE_MS);
    if (now < closeAt) return closeAt;
    return (await this.closeDormant(profile, now)) ? null : now + RECHECK_MS;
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

  /** Fresh from tally (not the last lease): no allowance; and no audience is registered to it. */
  async emptyElsewhere(account, now) {
    if (!(await this.meter().refresh(account)).ok) return false;
    if ((await readBalance(this.storage, now, { flush: false })).balance_microdollars !== 0) return false;
    return (await rpc(this.env.REGISTRY, 'global', 'list', { owner: account })).items.length === 0;
  }

  /** Tell every browser and the address on file, at the operator's expense: the account is empty. */
  async giveDormantNotice(now) {
    const closeAt = now + DORMANT_NOTICE_MS;
    const day = new Date(closeAt).toISOString().slice(0, 10);
    const title = 'Your account will be closed';
    const body = `Your devicebasedauth.org account has no balance and no live credentials, and has not been used for about a year. It will be closed, and its history deleted, on or after ${day}. To keep it, sign in before then.`;
    await this.tx(async tx => {
      const profile = await tx.get('profile');
      await tx.put('profile', { ...profile, dormant_notice_at: now });
      await this.audit(tx, now, 'account.dormant_notice', { close_after: closeAt });
      if (!profile.email || !emailConfigured(this.env)) return;
      const id = randomId('mail', 10);
      await tx.put(`mailq:${new Date(now).toISOString()}:${id}`, { id, subject: title, text: `${body}\n\nSign in: ${this.env.APP_ORIGIN || ''}/app.html\n\n--\nThis notice about your account is free.`, at: now, send_at: now, attempts: 0 });
      await this.scheduleWake(tx, now);
    });
    this.notify({ title, body, path: '#account', tag: 'dormant' }, now);
    return closeAt;
  }

  /** Delete the records, unless something changed since the checks. Returns whether it closed. */
  async closeDormant(checked, now) {
    return this.tx(async tx => {
      const profile = await tx.get('profile');
      if (profile.last_seen_at !== checked.last_seen_at || profile.dormant_notice_at !== checked.dormant_notice_at || await this.reliedOn(tx, now)) return false;
      const gone = [...await tx.list({})].filter(([key, row]) => key !== 'profile' && !(key.startsWith('device:') && row.revoked_at)).map(([key]) => key);
      for (let i = 0; i < gone.length; i += 128) await tx.delete(gone.slice(i, i + 128));
      await tx.put('profile', { account: profile.account, created_at: profile.created_at, closed_at: now });
      return true;
    });
  }
}
