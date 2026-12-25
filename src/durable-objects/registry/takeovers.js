/**
 * RegistryDO's site takeovers (todo/owner_requests.md, ^audience-reclaim): an account that proves it
 * runs a domain asks for the audience another account registered there. Each operation is
 * `(tx, args, now) => result`. One row per site, `take:<name>`, holds the request and, after it
 * ends, when the next may start.
 */
import { assert } from '../../utils/errors.js';
import { dropDelegate } from './delegates.js';
import { TAKEOVER_LIMITS } from '../../utils/limits.js';

const key = name => `take:${name}`;

/** waiting, ready (the wait is over), refused, withdrawn or expired. */
function stateOf(row, now) {
  if (row.ended) return row.ended;
  if (row.expires_at <= now) return 'expired';
  return row.due_at > now ? 'waiting' : 'ready';
}
const shown = (row, now) => ({ ...row, state: stateOf(row, now) });
const live = (row, now) => Boolean(row) && ['waiting', 'ready'].includes(stateOf(row, now));

/** This site's request, if `account` made it and it still runs. Refuses a site it cannot ask for. */
async function askable(tx, { name, account }, now) {
  const audience = await tx.get(`aud:${name}`);
  assert(audience, 'unknown_audience', `Unknown audience ${name}: register it instead`, 404);
  assert(!audience.first_party, 'takeover_refused', 'devicebasedauth.org\'s own sites cannot be taken over', 403);
  assert(audience.owner !== account, 'already_yours', 'This account already owns that audience', 409);
  const row = await tx.get(key(name));
  if (live(row, now)) {
    assert(row.to === account, 'takeover_pending', 'Another account has already asked for this site', 409, { expires_at: row.expires_at });
    return { audience, row };
  }
  assert(!(row?.again_at > now), 'takeover_too_soon', 'The last request for this site ended a short time ago', 409, { again_at: row?.again_at });
  return { audience, row: null };
}

/** The live request for `name`, which `account` must have made (`to`) or been asked (`from`). */
async function mine(tx, { name, account }, now) {
  const row = await tx.get(key(name));
  assert(live(row, now) && [row.to, row.from].includes(account), 'not_found', 'No request to take over that site', 404);
  return row;
}

const onSite = (url, name) => {
  const { hostname } = new URL(url);
  const site = name.replace(/:\d+$/, '');
  return hostname === site || hostname.endsWith(`.${site}`);
};

/**
 * The record under its new owner. What the old one could still use goes: its webhook and address
 * lists, its server keys, accounts it let issue or act for the site, and sign-in redirects off the
 * site itself.
 */
function handedOver(record, owner, now) {
  const { revocation_webhook: _w, account_events: _e, address_lists: _l, server_keys: _k, delegate: _d, ...kept } = record;
  return {
    ...kept, owner, updated_at: now,
    redirect_uris: (record.redirect_uris || []).filter(uri => onSite(uri, record.name)),
    ...(Array.isArray(record.grantable_by) ? { grantable_by: 'owner' } : {})
  };
}

export const TAKEOVER_OPERATIONS = {
  /** Who owns the site now, and this account's own running request for it, if any. */
  async 'takeover-ask'(tx, args, now) {
    const { audience, row } = await askable(tx, args, now);
    return { owner: audience.owner, takeover: row && shown(row, now) };
  },

  /** Start the wait. The caller checked the domain and told the owner, `from`. */
  async 'takeover-start'(tx, { takeover }, now) {
    const { name, from, to } = takeover;
    const { audience, row } = await askable(tx, { name, account: to }, now);
    assert(!row && audience.owner === from, 'takeover_pending', 'This site changed meanwhile; ask again', 409);
    await tx.put(key(name), takeover);
    return shown(takeover, now);
  },

  /** The owner refuses, or the account that asked withdraws. */
  async 'takeover-end'(tx, args, now) {
    const row = await mine(tx, args, now);
    const refused = row.from === args.account;
    const again_at = refused ? now + TAKEOVER_LIMITS.refusedMs : Math.max(now, row.requested_at + TAKEOVER_LIMITS.withdrawnMs);
    const ended = { ...row, ended: refused ? 'refused' : 'withdrawn', ended_at: now, again_at };
    await tx.put(key(row.name), ended);
    return shown(ended, now);
  },

  /** The owner lets `to` have the site without waiting. Again is harmless. */
  async 'takeover-allow'(tx, { name, account, to }, now) {
    const row = await mine(tx, { name, account }, now);
    assert(row.from === account, 'forbidden', 'Only the account that owns the site can allow this', 403);
    assert(row.to === to, 'takeover_pending', 'Another account is asking for this site now', 409);
    if (row.allowed_at) return shown(row, now);
    const allowed = { ...row, allowed_at: now, due_at: Math.min(row.due_at, now) };
    await tx.put(key(name), allowed);
    return shown(allowed, now);
  },

  /** Give the site to the account that asked, ending any delegate. The caller checked the domain again. */
  async 'takeover-move'(tx, { name, account }, now) {
    const { audience, row } = await askable(tx, { name, account }, now);
    assert(row && stateOf(row, now) === 'ready' && row.from === audience.owner, 'takeover_waiting', 'The wait is not over', 409);
    const next = handedOver(audience, account, now);
    await tx.put(`aud:${name}`, next);
    await tx.delete(key(name));
    return { audience: next, delegate: await dropDelegate(tx, name, now) };
  },

  /** The requests this account made or was asked, ended ones until another may start. */
  async takeovers(tx, { account, name }, now) {
    const rows = name ? [await tx.get(key(name))].filter(Boolean) : [...(await tx.list({ prefix: 'take:' })).values()];
    return { items: rows.filter(row => (row.to === account || row.from === account) && (row.again_at ?? row.expires_at) > now).map(row => shown(row, now)) };
  }
};
