import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { RECORD_RETENTION_MS } from './shared.js';
import { credentialState } from './credentials.js';
import { PUBLISH_INTERVAL_MS, REPUBLISH_AFTER_MS, ADDRESS_LIST_LIFETIME_S, extensionDays } from '../../services/address-lists.js';
import { DAY, MINUTE } from '../../utils/time.js';

/**
 * What address lists and named lists (areas, hours, roles) have in common: a metadata row whose
 * signed copy is published to R2, re-signed while its prepaid life lasts, and replaced by a
 * tombstone when deleted. A row's `publish_due` says when its copy is next to be written.
 */

// A deleted list's tombstone outlives every copy a verifier could still hold; then it is removed.
const PURGE_AFTER_MS = ADDRESS_LIST_LIFETIME_S * 1000 + DAY;

/**
 * Charge a create (no `paidUntil`) or a replace: one `address_list` per unit, and one
 * `address_list_day` for each day it extends the list's prepaid published life (re-signed about
 * daily until 13 months after its last change; plan §11).
 */
export function listPrice(units, paidUntil, now) {
  const days = extensionDays(Math.max(paidUntil || 0, now), now + RECORD_RETENTION_MS);
  return { units, days, amount: units * price('address_list') + days * price('address_list_day') };
}

/** Charge what listPrice() answered for list `id`. */
export const chargeList = (tx, id, { units, days, amount }, now) => charge(tx, { kind: 'address_list', amount, detail: { list: id, units, days } }, now);

/**
 * A change its owner approved (api/list-changes.js) replaces the version they were shown and no
 * other. True when this very change was made already, by an attempt that stopped part way.
 */
export function alreadyMade(meta, approved) {
  if (!approved) return false;
  if (meta?.change_id === approved.change) return true;
  assert(meta && !meta.deleted_at && meta.ver === approved.ver, 'change_outdated', 'The list changed after this was asked; ask again', 409);
  return false;
}

/** What a list's row records of the approved change made to it, so alreadyMade() knows it again. */
export const madeBy = approved => approved ? { change_id: approved.change } : {};

/** The live credentials with a grant that `names` the list (to show before a change or delete). */
export async function credentialsNaming(tx, names, now) {
  return [...(await tx.list({ prefix: 'cred:' })).values()].filter(c => credentialState(c, now) === 'active' && c.grants?.some(names)).map(c => ({ cid: c.cid, device_id: c.device_id, aud: c.aud, exp: c.exp }));
}

/**
 * When to publish a change: now, unless the list was published in the last minute (then once
 * that minute is over, from the alarm), so a list is published at most once a minute.
 */
export async function schedulePublish(account, tx, meta, now) {
  meta.publish_due = meta.published_at && meta.published_at > now - PUBLISH_INTERVAL_MS ? meta.published_at + PUBLISH_INTERVAL_MS : now;
  if (meta.publish_due > now) await account.scheduleWake(tx, meta.publish_due);
}

/** When a list next needs this module, or null: a change waiting, a purge, or the next re-signing. */
function nextLook(meta, now) {
  if (meta.publish_due !== null) return Math.max(meta.publish_due, now + 1000);
  if (meta.deleted_at) return meta.deleted_at + PURGE_AFTER_MS;
  const resign = meta.published_at + REPUBLISH_AFTER_MS;
  return meta.paid_until > resign ? resign : null;
}

function publishDue(meta, now) {
  const resign = !meta.deleted_at && meta.published_at !== null && meta.published_at <= now - REPUBLISH_AFTER_MS && meta.paid_until > now;
  return (meta.publish_due !== null && meta.publish_due <= now) || resign;
}

/** Bring one list's published copy up to date; when to look at it again, or null. */
async function bringUpToDate(account, { what, rowKey, objectKey, publish }, meta, now) {
  if (meta.deleted_at && meta.publish_due === null && meta.deleted_at + PURGE_AFTER_MS <= now) {
    await account.env.STATUS_BUCKET.delete(objectKey(meta.id));
    await account.storage.delete(rowKey(meta.id));
    return null;
  }
  if (!publishDue(meta, now)) return nextLook(meta, now);
  try { await publish(meta); } catch (error) {
    console.error(`${what} publish failed`, meta.id, error?.message);
    return now + MINUTE;
  }
  // A change made while the put was in flight keeps its own publish_due.
  const published = await account.tx(async tx => {
    const current = await tx.get(rowKey(meta.id));
    if (!current) return meta;
    current.published_at = now;
    if (current.ver === meta.ver) current.publish_due = null;
    await tx.put(rowKey(meta.id), current);
    return current;
  });
  return nextLook(published, now);
}

async function publishAll(account, kind, now) {
  let next = null;
  for (const meta of (await account.storage.list({ prefix: kind.rowKey('') })).values()) {
    if (kind.skip?.(meta)) continue;
    const at = await bringUpToDate(account, kind, meta, now);
    if (at !== null) next = Math.min(next ?? Infinity, at);
  }
  if (next !== null) await account.alarmBy(next);
  return next;
}

/**
 * Publish what is due (changes, tombstones, and the re-signing of lists whose copy is getting
 * old while their prepaid life lasts), purge long-deleted lists, and return when to look again.
 * Called after each change and from the account's alarm; a failed R2 put is retried then.
 * One run at a time per kind, so an older version can never be put after a newer one.
 * @param {object} account the AccountDO
 * @param {{ what: string, rowKey: (id: string) => string, objectKey: (id: string) => string, publish: (meta: object) => Promise<unknown>, skip?: (meta: object) => boolean }} kind
 */
export function publishLists(account, kind, now) {
  account.listPublishing ??= new Map();
  const run = (account.listPublishing.get(kind.what) || Promise.resolve()).catch(() => {}).then(() => publishAll(account, kind, now));
  account.listPublishing.set(kind.what, run);
  return run;
}
