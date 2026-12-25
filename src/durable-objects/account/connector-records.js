import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { monthOf } from '../../utils/time.js';

/** Checks and charges on connector records (task B17), shared by the gateway and MCP tasks. */

/** Is this a live connector record the caller may use (its OAuth client, or its agent key)? */
function usable(record, { client, key_hash }, now) {
  if (!record || record.purpose !== 'connector' || record.revoked_at || record.exp * 1000 <= now) return false;
  return key_hash ? record.agent_key?.hash === key_hash : !record.agent_key && record.client === client;
}

/** The connector record of a call ({ cid, client, key_hash }), refused unless live and the caller's. */
export async function callerRecord(tx, caller, now) {
  const record = await tx.get(`cred:${caller.cid}`);
  assert(usable(record, caller, now), 'invalid_token', 'This connection was revoked or has expired', 401);
  return record;
}

/** The client's live record, which must already reach `site`. */
export async function connectedRecord(tx, client, site, now) {
  const cid = await tx.get(`connector:${client}`);
  const record = cid ? await tx.get(`cred:${cid}`) : null;
  assert(record && record.purpose === 'connector' && !record.revoked_at && record.exp * 1000 > now && record.aud.includes(site), 'not_connected', 'This client is not connected to that site for this account; connect it once through the consent screen', 400);
  return record;
}

/** A site tool's actions (VX6 step-up): check them before anything is charged. */
export function requireSiteActions(record, site, actions) {
  const granted = record.grants.flatMap(g => g.actions);
  const reaches = record.aud.includes(site);
  const missing = reaches ? actions.filter(a => !granted.includes(a)) : actions;
  assert(reaches || missing.length, 'site_not_connected', `This connection does not reach ${site}; connect it through the consent screen first`, 403);
  assert(!missing.length, 'insufficient_scope', `This connection does not allow ${missing.join(', ')}`, 403, { missing, granted });
}

/**
 * Charge a connector's call; returns what was charged. An agent key's monthly cap (UTC month, µ$)
 * is checked and counted with the charge, so two concurrent calls cannot both slip under it.
 */
export async function chargeConnector(tx, cid, record, { kind, amount }, now) {
  if (!amount) return 0;
  const cap = record.agent_key?.cap ?? null;
  let spend = null;
  if (cap !== null) {
    const month = monthOf(now);
    spend = record.agent_key.spend?.month === month ? record.agent_key.spend : { month, microdollars: 0 };
    assert(spend.microdollars + amount <= cap, 'agent_key_cap_reached', `This agent key has spent ${spend.microdollars} of its ${cap} µ$ cap for ${month}; raise the cap or wait for next month`, 402);
  }
  const paid = await charge(tx, { kind, amount, aggregate: true }, now);
  if (spend && paid.charged) {
    record.agent_key = { ...record.agent_key, spend: { month: spend.month, microdollars: spend.microdollars + paid.charged } };
    await tx.put(`cred:${cid}`, record);
  }
  return paid.charged;
}
