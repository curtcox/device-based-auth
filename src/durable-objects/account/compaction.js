import { changeDropAt } from './change-requests.js';
import { RECORD_RETENTION_MS, EXPIRED_VISIBLE_MS, COMPACTION_INTERVAL_MS, enrollmentTokenState } from './shared.js';
import { MINUTE } from '../../utils/time.js';

const COMPACTION_PAGE = 500;

/** When an enrollment token stopped (or will stop) working. */
function tokenEnd(token, now) {
  const state = enrollmentTokenState(token, now);
  if (state === 'revoked') return token.revoked_at;
  return state === 'used_up' ? token.last_used_at ?? token.created_at : token.expires_at;
}

/** Kinds of row dropped by their own dates alone: `dropAt` says when (Infinity: not while it is like this). */
const AGED_ROWS = [
  { prefix: 'receipt:', dropAt: receipt => receipt.created_at + RECORD_RETENTION_MS },
  // Revoked API keys and connected apps, and enrollment tokens that ended, go 13 months after
  // they stopped working (they are free to make, and capped only while active).
  { prefix: 'key:', dropAt: key => key.revoked_at ? key.revoked_at + RECORD_RETENTION_MS : Infinity },
  { prefix: 'etok:', dropAt: (token, now) => tokenEnd(token, now) + RECORD_RETENTION_MS },
  // Credentials other accounts issued to this account's linked devices (home-links.js) go once
  // they have been expired for 30 days; a revoked one went when its issuer said so.
  { prefix: 'held:', dropAt: held => held.exp * 1000 + EXPIRED_VISIBLE_MS },
  { prefix: 'chreq:', dropAt: change => changeDropAt(change) }
];

/** What one compaction found: the keys to drop, when the next row falls due, and whether it stopped early. */
class Sweep {
  constructor(now) { this.now = now; this.due = []; this.nextDue = Infinity; this.more = false; }

  /** Drop the row at `dropAt`: now if that is past (and `may`), else remember it. Is it dropped now? */
  add(key, dropAt, may = true) {
    const drop = dropAt <= this.now && may;
    if (drop) this.due.push(key); else this.nextDue = Math.min(this.nextDue, dropAt);
    return drop;
  }

  nextAt() {
    if (this.more) return this.now + MINUTE;
    return this.nextDue === Infinity ? null : Math.max(this.nextDue, this.now + COMPACTION_INTERVAL_MS);
  }
}

/**
 * Ageing out records whose prepaid storage is over. Mixed into AccountDO (account-do.js): `this`
 * is the account's Durable Object.
 */
export class AccountCompaction {
  /**
   * Drop records whose prepaid 13 months are over (master plan §8.3): expired credentials issued
   * more than RECORD_RETENTION_MS ago (and expired at least EXPIRED_VISIBLE_MS ago), devices with no
   * credential left and nothing issued to them in that time, and audit, ledger and receipt rows
   * older than that, and revoked API keys and ended enrollment tokens. Kept: revoked devices (so a revoked key never comes back without a recent
   * sign-in), deposits, the daily aggregate ledger rows and monthly summaries (one per day or month,
   * not per operation), and anything with a revocation still in the outbox. Each issue, renewal
   * and audience change prepays the deletes of the rows it wrote (cost-policy.js).
   * Returns the time it next has work, or null when the account has no records left to age out.
   */
  async compact(now) {
    const state = await this.storage.get('compaction');
    if (!state || state.next_at > now) return state?.next_at ?? null;
    const sweep = new Sweep(now);
    const liveDevices = await this.sweepCredentials(sweep);
    for (const [key, device] of await this.storage.list({ prefix: 'device:' })) {
      if (!device.revoked_at && !liveDevices.has(device.id)) sweep.add(key, (device.last_issued_at ?? device.created_at) + RECORD_RETENTION_MS, !sweep.more);
    }
    await this.sweepHistory(sweep);
    for (const { prefix, dropAt } of AGED_ROWS) {
      for (const [key, row] of await this.storage.list({ prefix })) sweep.add(key, dropAt(row, now));
    }
    const { due } = sweep;
    for (let i = 0; i < due.length; i += 128) await this.storage.delete(due.slice(i, i + 128));
    const nextAt = sweep.nextAt();
    if (nextAt === null) await this.storage.delete('compaction');
    else await this.storage.put('compaction', { next_at: nextAt, compacted_at: now, dropped: due.length });
    return nextAt;
  }

  /** Expired credentials, at most a page of them; returns the devices that keep one. */
  async sweepCredentials(sweep) {
    const pending = new Set([...(await this.storage.list({ prefix: 'outbox:' })).keys()].map(k => k.split(':')[1]));
    const liveDevices = new Set();
    let startAfter;
    for (;;) {
      const rows = await this.storage.list({ prefix: 'cred:', limit: COMPACTION_PAGE, ...(startAfter ? { startAfter } : {}) });
      for (const [key, cred] of rows) {
        const dropAt = Math.max(cred.created_at + RECORD_RETENTION_MS, cred.exp * 1000 + EXPIRED_VISIBLE_MS);
        if (!sweep.add(key, dropAt, !pending.has(cred.cid) && sweep.due.length < COMPACTION_PAGE)) liveDevices.add(cred.device_id);
      }
      if (rows.size < COMPACTION_PAGE) break;
      startAfter = [...rows.keys()].at(-1);
    }
    sweep.more = sweep.due.length === COMPACTION_PAGE;
    return liveDevices;
  }

  /** Audit and ledger rows. Their keys start with an ISO timestamp, so the old ones come first. */
  async sweepHistory(sweep) {
    const cutoff = new Date(sweep.now - RECORD_RETENTION_MS).toISOString();
    for (const prefix of ['audit:', 'ledger:']) {
      const old = await this.storage.list({ prefix, end: `${prefix}${cutoff}`, limit: COMPACTION_PAGE });
      for (const [key, row] of old) if (prefix === 'audit:' || (row.amount_microdollars < 0 && !row.aggregate)) sweep.due.push(key);
      if (old.size === COMPACTION_PAGE) sweep.more = true;
    }
    // Charges' ledger rows age with their receipts (same id, same time), so only audit needs a look.
    const [firstAudit] = await this.storage.list({ prefix: 'audit:', start: `audit:${cutoff}`, limit: 1 });
    if (firstAudit) sweep.nextDue = Math.min(sweep.nextDue, firstAudit[1].at + RECORD_RETENTION_MS);
  }
}
