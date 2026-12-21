import { assert } from '../../utils/errors.js';
import { charge, readBalance } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { scheduleCompaction } from './shared.js';
import { DAY } from '../../utils/time.js';

/**
 * Service credentials an owner's consent issues to devicebasedauth.org itself (the joined view and
 * site events): charged and counted as issuances, and renewed while they are used.
 */

const monthOf = now => new Date(now).toISOString().slice(0, 7);

/** Refuse when the account has issued its daily limit of credentials. */
export async function requireIssueAllowance(account, tx, now) {
  const settings = await account.settings(tx);
  const balance = await readBalance(tx, now, { flush: false });
  assert((balance.day.counts?.issue || 0) < settings.max_issues_per_day, 'issuance_limit', 'Daily issuance limit reached', 429);
}

/** Charge the consent's credential `cid` and revoke the one it replaces; { paid, previous }. */
export async function replaceConsent(account, tx, { cid, pointer, reason }, now) {
  const paid = await charge(tx, { id: `issue-${cid}`, kind: 'issue', amount: price('issue') }, now);
  const previous = await tx.get(pointer);
  const old = previous?.cid ? await tx.get(`cred:${previous.cid}`) : null;
  if (old) await account.revokeOne(tx, old, now, reason);
  return { paid, previous };
}

/**
 * Renew a consent's credential that is due, within the account's renewal cap and balance;
 * returns when to look again.
 */
export async function renewConsent(account, tx, cred, now) {
  const cap = (await account.settings(tx)).max_renewals_per_credential_per_month;
  const used = cred.renewals?.period === monthOf(now) ? cred.renewals.count : 0;
  const balance = await readBalance(tx, now, { flush: false });
  if (balance.balance_microdollars < price('renew') || (cap !== null && used >= cap)) return Math.min(cred.exp * 1000, now + DAY);
  await charge(tx, { id: `renew-${cred.cid}-${cred.version + 1}`, kind: 'renew', amount: price('renew') }, now);
  const iat = Math.floor(now / 1000); const version = cred.version + 1;
  await tx.put(`cred:${cred.cid}`, { ...cred, version, jti: `${cred.cid}.${version}`, iat, exp: iat + cred.lifetime,
    renewed_at: now, renewals: { period: monthOf(now), count: used + 1 }, events: [...cred.events, { at: now, type: 'renewed' }].slice(-20) });
  await account.audit(tx, now, 'credential.renewed', { cid: cred.cid });
  await scheduleCompaction(tx, now);
  return (iat + cred.lifetime * 2 / 3) * 1000;
}
