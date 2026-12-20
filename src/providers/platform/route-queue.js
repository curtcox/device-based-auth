/**
 * The ProviderDO's event queue and delivery-id dedupe (VX4(a)), shared by webhook receipt
 * (`ProviderDO`) and watch catch-up (`watch-sync.js`). `store` is a transaction or the storage
 * itself: both have the same get/put/delete/list.
 */
import { randomId } from '../../utils/ids.js';
import { DAY } from '../../utils/time.js';

export const MAX_DEDUP_ENTRIES = 500;
export const MAX_EVENT_QUEUE = 50;
const DEDUP_TTL_MS = DAY;

/** Record a delivery id; true when it was already seen within a day. */
export async function seenDelivery(store, deliveryId, now) {
  if (!deliveryId) return false;
  const seen = await store.get(`dedup:${deliveryId}`);
  if (seen && seen.expires_at > now) return true;
  const dedups = [...(await store.list({ prefix: 'dedup:', limit: MAX_DEDUP_ENTRIES + 1 })).entries()];
  if (dedups.length >= MAX_DEDUP_ENTRIES) {
    dedups.sort((a, b) => (a[1].stored_at ?? 0) - (b[1].stored_at ?? 0));
    await store.delete(dedups[0][0]);
  }
  await store.put(`dedup:${deliveryId}`, { stored_at: now, expires_at: now + DEDUP_TTL_MS });
  return false;
}

/** How many events wait for delivery. */
export async function queuedCount(store) {
  return (await store.list({ prefix: 'evq:', limit: MAX_EVENT_QUEUE })).size;
}

/**
 * Queue one trimmed event for a route's destination (delivered by the alarm). `fetch` asks the
 * alarm to read the changed item through the vendor first (watch routes, `watch-sync.js`).
 */
export async function queueEvent(store, route, eventType, vendorEvent, data, now, fetch) {
  const jti = randomId('evt', 16);
  await store.put(`evq:${jti}`, {
    jti, route_id: route.id, provider: route.provider, instance: route.instance,
    installation_id: route.installation_id, account: route.account,
    event_type: eventType, vendor_event: vendorEvent, destination: route.destination,
    data, created_at: now, next_at: now, attempts: 0, charged: false, ...(fetch ? { fetch } : {}),
    // A watch route's delivery also reads the changed item: its own price (watch-sync.js).
    ...(route.watch ? { charge_kind: 'provider_watch_event' } : {})
  });
}
