import { assert } from '../../utils/errors.js';
import { DAY } from '../../utils/time.js';

/**
 * Constants and record helpers shared by the AccountDO (account-do.js) and its operation groups
 * in this folder. account-do.js re-exports the public ones, so importers keep using that path.
 */

/** Default page size for the account's lists. */
export const PAGE = 50;

// Records are prepaid for 13 months (master plan §8.3, docs/business/pricing.md). After that,
// compact() drops them so no account's storage grows forever on what it once paid.
export const RECORD_RETENTION_MS = 395 * DAY;
// An expired credential stays visible this long even if it is older than the retention period
// (a renewed credential can be years old when it finally expires).
export const EXPIRED_VISIBLE_MS = 30 * DAY;
// Compaction runs at most this often, so its alarm wake-up and bookkeeping write are shared by
// everything that fell due in between.
export const COMPACTION_INTERVAL_MS = 7 * DAY;

/** Make sure compaction will look at this account once the rows written now age out. */
export async function scheduleCompaction(tx, now) {
  if (await tx.get('compaction')) return;
  const at = now + RECORD_RETENTION_MS;
  await tx.put('compaction', { next_at: at });
  const alarm = await tx.getAlarm();
  if (!alarm || alarm > at) await tx.setAlarm(at);
}

/**
 * A credential's monthly spending limit ({ cid, limit_microdollars }), counted in `field` of its
 * own record. Refuses when `amount` would pass it; otherwise returns a function that records what
 * was really charged, to call in the same transaction.
 */
export async function spendWithin(tx, budget, field, amount, now, message = "This credential has reached its grant's monthly spending limit on audience changes; the owner can make this change, or wait for the next UTC month") {
  const month = new Date(now).toISOString().slice(0, 7);
  // A connected app's record has no expiry of its own; a credential's does.
  const { key_id, cid } = budget;
  const row = key_id ? `key:${key_id}` : `cred:${cid}`;
  const holder = await tx.get(row);
  assert(holder && !holder.revoked_at && (key_id || holder.exp * 1000 > now), 'revoked', 'Credential is no longer active', 401);
  const spent = holder[field]?.month === month ? holder[field].microdollars : 0;
  assert(spent + amount <= budget.limit_microdollars, 'credential_budget_reached', message, 402,
    { ...(key_id ? { key_id } : { cid }), limit_microdollars: budget.limit_microdollars, spent_microdollars: spent, price_microdollars: amount, month });
  return charged => tx.put(row, { ...holder, [field]: { month, microdollars: spent + charged } });
}

/** Gate kinds that can stand in for a recent sign-in: a factor, or another of the owner's devices. */
export const REVERIFY_KINDS = Object.freeze(['webauthn', 'totp', 'dba-device']);

/** active | expired | revoked */
export function credentialState(cred, now = Date.now()) {
  if (cred.revoked_at) return 'revoked';
  if (cred.exp * 1000 <= now) return 'expired';
  return 'active';
}

/** active | expired | revoked | used_up */
export function enrollmentTokenState(token, now = Date.now()) {
  if (token.revoked_at) return 'revoked';
  if (token.expires_at <= now) return 'expired';
  if (token.uses >= token.max_uses) return 'used_up';
  return 'active';
}

/**
 * Does the dashboard gate hold this session (a Clerk session, a local session, or a dashboard
 * device's credential)? 'open' without a dashboard gate, else 'confirmed' or 'locked'.
 */
export async function dashboardState(storage, session, now) {
  const settings = await storage.get('signin_gates');
  if (!settings?.dashboard) return 'open';
  const confirmed = await storage.get(`dashsess:${session}`);
  return confirmed && confirmed.until > now ? 'confirmed' : 'locked';
}
