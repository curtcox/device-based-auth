/**
 * RegistryDO's site delegates (done/site_delegate.md): the owner asks one other account to act for
 * the site, that account accepts, and it may from 7 days later until either ends it. One row per
 * site, `del:<name>`, holds the arrangement; the audience's record carries `delegate` from
 * acceptance on, so whoever reads the record knows. Each operation is `(tx, args, now) => result`.
 */
import { assert } from '../../utils/errors.js';
import { DELEGATE_LIMITS } from '../../utils/limits.js';

const key = name => `del:${name}`;
const LIVE = ['asked', 'waiting', 'active'];

/** asked, waiting (accepted, not started), active, or how it ended: declined, withdrawn, stopped, expired. */
function stateOf(row, now) {
  if (row.ended) return row.ended;
  if (!row.since) return row.expires_at <= now ? 'expired' : 'asked';
  return row.since > now ? 'waiting' : 'active';
}
const shown = (row, now) => ({ ...row, state: stateOf(row, now) });
const live = (row, now) => Boolean(row) && LIVE.includes(stateOf(row, now));

/** The site's running request to this same account, or null when `owner` may ask. */
async function askable(tx, { name, owner, account }, now) {
  const audience = await tx.get(`aud:${name}`);
  assert(audience, 'unknown_audience', `Unknown audience ${name}`, 404);
  assert(audience.owner === owner, 'forbidden', 'You do not own this audience', 403);
  assert(account !== owner, 'invalid_account', 'That account owns the site and may act for it already');
  const row = await tx.get(key(name));
  if (live(row, now)) {
    assert(row.account === account && !row.since, 'delegate_exists', `${row.account} was already named for this site; end that first`, 409, { account: row.account });
    return row;
  }
  assert(!(row?.again_at > now), 'delegate_too_soon', 'The last request for this site ended a short time ago', 409, { again_at: row?.again_at });
  return null;
}

/** The live row for `name`, which `account` must be a party to. */
async function mine(tx, { name, account }, now) {
  const row = await tx.get(key(name));
  assert(live(row, now) && [row.owner, row.account].includes(account), 'not_found', 'No account was named to act for that site', 404);
  return row;
}

async function setOnRecord(tx, name, delegate) {
  const { delegate: _was, ...audience } = await tx.get(`aud:${name}`);
  await tx.put(`aud:${name}`, delegate ? { ...audience, delegate } : audience);
}

/** The site is changing owner: its arrangement ends with the old one. Returns the row that ended, or null. */
export async function dropDelegate(tx, name, now) {
  const row = await tx.get(key(name));
  if (row) await tx.delete(key(name));
  return live(row, now) ? shown(row, now) : null;
}

export const DELEGATE_OPERATIONS = {
  /** May `owner` ask `account`? Answers the same request when it is already waiting for an answer. */
  async 'delegate-askable'(tx, args, now) {
    const row = await askable(tx, args, now);
    return { delegate: row && shown(row, now) };
  },

  async 'delegate-ask'(tx, { name, owner, account }, now) {
    const row = await askable(tx, { name, owner, account }, now) ?? { name, owner, account, asked_at: now, expires_at: now + DELEGATE_LIMITS.askMs };
    await tx.put(key(name), row);
    return shown(row, now);
  },

  /** The account named accepts; it may act from `since`. The caller told both accounts first. */
  async 'delegate-accept'(tx, { name, owner, account, since }, now) {
    const row = await mine(tx, { name, account }, now);
    assert(row.account === account && row.owner === owner, 'not_found', 'You were not asked to act for that site', 404);
    if (row.since) return shown(row, now);
    const accepted = { ...row, accepted_at: now, since };
    await tx.put(key(name), accepted);
    await setOnRecord(tx, name, { account, since });
    return shown(accepted, now);
  },

  /** Either account ends it, at once. */
  async 'delegate-end'(tx, { name, account }, now) {
    const row = await mine(tx, { name, account }, now);
    const declined = !row.since && row.account === account;
    const ended = {
      ...row, ended: row.since ? 'stopped' : declined ? 'declined' : 'withdrawn', ended_at: now, ended_by: account,
      again_at: declined ? now + DELEGATE_LIMITS.declinedMs : Math.max(now, row.asked_at + DELEGATE_LIMITS.withdrawnMs)
    };
    await tx.put(key(name), ended);
    if (row.since) await setOnRecord(tx, name, null);
    return shown(ended, now);
  },

  /** The arrangements this account is a party to; ended ones until another may start. */
  async delegates(tx, { account, name }, now) {
    const rows = name ? [await tx.get(key(name))].filter(Boolean) : [...(await tx.list({ prefix: 'del:' })).values()];
    return { items: rows.filter(row => [row.owner, row.account].includes(account) && (live(row, now) || row.again_at > now)).map(row => shown(row, now)) };
  }
};
