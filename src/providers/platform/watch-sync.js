/**
 * Watch-route work done by the ProviderDO alarm before delivery (task B17 VX4, B15 MS4,
 * B16 GO4; todo/vendor_integrations.md §4 VX4(a) "enrich through the VX3 proxy with the route
 * owner's grant"). Two jobs, both with the route owner's stored user token:
 *
 * - **Fetch**: a queued event whose notification named an item (Graph mail and events, a Drive
 *   file) gets a trimmed copy of that item in `data.item`. If the read fails, the event still goes,
 *   thin, with `item_unavailable` (the code), so a vendor outage never holds deliveries back.
 * - **Catch up**: a route marked `sync_due` (a Graph drive or list notification, a Calendar channel
 *   call, `missed`, a recreated subscription) lists what changed since its cursor and queues one
 *   event per changed item, deduplicated by item and version. The cursor advances only when every
 *   listed change was queued, so a full queue or an error repeats the listing, never skips it.
 *
 * Each queued event is charged `provider_event` at delivery, as before. A catch-up that finds
 * nothing is bounded operator cost, like the free public receipt that caused it: notifications
 * coalesce into one mark per route, read once per alarm.
 */
import { flagEnabled } from '../registry.js';
import { WATCHES, watchToken, storageStore, watchMode } from './watches.js';
import microsoft from './microsoft.js';
import google from './google.js';
import { MAX_EVENT_QUEUE, queueEvent, queuedCount, seenDelivery } from './route-queue.js';
import { MINUTE } from '../../utils/time.js';

const ADAPTERS = Object.freeze({ microsoft, google });
const RETRY_MS = MINUTE;

/** Runs both jobs; returns when to wake next (null when nothing is waiting). */
export async function syncWatchWork(env, storage, now) {
  const install = await storage.get('install');
  if (!install || install.revoked_at || install.suspended) return null;
  // One token per route per alarm: each one is a refresh-token exchange at the vendor.
  const tokens = new Map();
  const tokenFor = route => {
    if (!tokens.has(route.id)) {
      const adapter = ADAPTERS[route.provider];
      tokens.set(route.id, watchToken(env, adapter, install, { account: route.account, ...route.watch }, storageStore(env, storage, install, route.account)));
    }
    return tokens.get(route.id);
  };
  const usable = route => route?.watch?.status === 'live' && ADAPTERS[route.provider] && flagEnabled(env, ADAPTERS[route.provider].flag);
  await fetchQueued(env, storage, install, usable, tokenFor);
  return catchUp(env, storage, now, usable, tokenFor);
}

// At most MAX_EVENT_QUEUE (50) reads per alarm, one per queued event.
async function fetchQueued(env, storage, install, usable, tokenFor) {
  for (const [key, item] of await storage.list({ prefix: 'evq:', limit: MAX_EVENT_QUEUE })) {
    if (!item.fetch) continue;
    const { fetch: _fetch, ...rest } = item;
    const route = await storage.get(`route:${item.route_id}`);
    const data = usable(route) ? await fetchedData(env, route, item, { install, tokenFor }) : item.data;
    await storage.put(key, { ...rest, data });
  }
}

/** A queued event's data with the changed item (and the roster change it means), or why each is missing. */
async function fetchedData(env, route, { fetch, ...event }, { install, tokenFor }) {
  const adapter = WATCHES[route.provider];
  const reason = err => String(err.code || 'error').slice(0, 64);
  let data = event.data;
  let token = null;
  try {
    token = await tokenFor(route);
    const found = await adapter.fetchItem(env, token, route.watch, fetch);
    if (found) data = { ...data, item: found };
  } catch (err) { data = { ...data, item_unavailable: reason(err) }; }
  if (!token || !adapter.applyRoster) return data;
  try {
    const roster = await adapter.applyRoster(env, token, route.watch, { ...event, data }, install);
    return roster ? { ...data, roster } : data;
  } catch (err) { return { ...data, roster_unavailable: reason(err) }; }
}

async function catchUp(env, storage, now, usable, tokenFor) {
  let next = null;
  for (const [key, route] of await storage.list({ prefix: 'route:', limit: 25 })) {
    const w = route.watch;
    if (!w?.sync_due || !usable(route) || watchMode(route) !== 'sync') continue;
    const mark = w.sync_due;
    let result;
    try {
      result = await WATCHES[route.provider].changes(env, await tokenFor(route), w);
    } catch (err) {
      await settle(storage, key, mark, { last_sync_error: String(err.code || 'error').slice(0, 64) }, false);
      next = Math.min(next ?? Infinity, now + RETRY_MS);
      continue;
    }
    let complete = true;
    for (const change of result.items) {
      if (!route.events.includes('*') && !route.events.includes(change.vendor_event)) continue;
      if (await queuedCount(storage) >= MAX_EVENT_QUEUE) { complete = false; break; }
      if (await seenDelivery(storage, change.delivery_id, now)) continue;
      await queueEvent(storage, route, { type: `${route.provider}.event`, vendor_event: change.vendor_event, data: { ...change.data, installation_id: route.installation_id, route_id: route.id } }, now);
    }
    if (!complete) {
      next = Math.min(next ?? Infinity, now + RETRY_MS);
      continue;
    }
    const cleared = await settle(storage, key, mark, { cursor: result.cursor, synced_at: now }, !result.more);
    if (result.more || !cleared) next = Math.min(next ?? Infinity, now + 50);
  }
  return next;
}

/**
 * Write the outcome on the route as it is now (it may have changed while the vendor answered).
 * The mark is cleared only if no newer notification set a new one; returns whether it was.
 */
async function settle(storage, key, mark, fields, clear) {
  const fresh = await storage.get(key);
  if (!fresh?.watch) return true;
  const { last_sync_error: _e, ...watch } = fresh.watch;
  const cleared = clear && watch.sync_due === mark;
  if (cleared) delete watch.sync_due;
  const { cursor: _c, ...rest } = fields;
  if ('cursor' in fields) {
    delete watch.cursor;
    // No cursor to be had (a calendar too large to list): the route delivers channel calls thin.
    if (fields.cursor) watch.cursor = fields.cursor; else watch.sync_unavailable = true;
  }
  await storage.put(key, { ...fresh, watch: { ...watch, ...rest } });
  return cleared || !clear;
}
