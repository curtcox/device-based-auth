import { assert } from '../../utils/errors.js';
import { callerRecord, chargeConnector } from './connector-records.js';
import { checkEventGrants, MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR } from '../../services/mcp-events.js';

const SUB_PREFIX = 'mcpsub:';

const visibleSub = s => ({
  subscriptionId: s.id,
  url: s.url,
  events: s.events,
  filter: s.filter,
  createdAt: new Date(s.created_at).toISOString(),
  expiresAt: new Date(s.expires_at).toISOString(),
  refreshBefore: new Date(s.refresh_before).toISOString()
});

/** Live subscriptions of one connector. */
const liveSubs = async (tx, cid, now) => [...(await tx.list({ prefix: SUB_PREFIX })).values()].filter(sub => sub.cid === cid && sub.expires_at > now);

async function requireSubscriptionRoom(tx, cid, now) {
  assert((await liveSubs(tx, cid, now)).length < MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR, 'too_many_subscriptions', `At most ${MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR} active event subscriptions per connection`, 409);
}

/**
 * MCP Event subscriptions bound to a connector record (task B17 VX4(c) OA4). Mixed into
 * AccountDO. Secrets are sealed write-only blobs and are never returned or logged.
 */
export class AccountMcpEvents {
  /** Check connector grants, subscription cap and reserve the subscribe fee before the challenge POST. */
  async op_mcp_event_prepare({ cid, client, key_hash, events, price }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      const record = await callerRecord(tx, { cid, client, key_hash }, now);
      const checked = checkEventGrants(record, events);
      if (!checked.ok) {
        const status = checked.code === 'invalid_events' ? 400 : 403;
        assert(false, checked.code, checked.message, status, checked.missing ? { missing: checked.missing, granted: checked.granted } : undefined);
      }
      await requireSubscriptionRoom(tx, cid, now);
      const charged = await chargeConnector(tx, cid, record, { kind: 'trust_change', amount: price }, now);
      return { record, types: checked.types, charged };
    });
  }

  /** Store a verified subscription after the callback answered the signed challenge. */
  async op_mcp_event_store({ cid, client, key_hash, id, url, events, filter, sealed_secret, ttl_seconds }, now) {
    return this.tx(async tx => {
      await callerRecord(tx, { cid, client, key_hash }, now);
      await requireSubscriptionRoom(tx, cid, now);
      const expires_at = now + ttl_seconds * 1000;
      const refresh_before = now + Math.floor(ttl_seconds * 750);
      const sub = { id, cid, url, events, filter, secret: sealed_secret, created_at: now, updated_at: now, expires_at, refresh_before };
      await tx.put(`${SUB_PREFIX}${id}`, sub);
      await this.audit(tx, now, 'mcp_events.subscribed', { id, cid, url, events });
      await this.scheduleWake(tx, expires_at);
      return visibleSub(sub);
    });
  }

  /** Extend a live subscription's expiry (charged renew). */
  async op_mcp_event_refresh({ cid, client, key_hash, id, ttl_seconds, price }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      const record = await callerRecord(tx, { cid, client, key_hash }, now);
      const sub = await tx.get(`${SUB_PREFIX}${id}`);
      assert(sub && sub.cid === cid && sub.expires_at > now, 'not_found', 'Event subscription not found or expired', 404);
      await chargeConnector(tx, cid, record, { kind: 'renew', amount: price }, now);
      sub.updated_at = now;
      sub.expires_at = now + ttl_seconds * 1000;
      sub.refresh_before = now + Math.floor(ttl_seconds * 750);
      await tx.put(`${SUB_PREFIX}${id}`, sub);
      await this.scheduleWake(tx, sub.expires_at);
      return visibleSub(sub);
    });
  }

  /** Cancel one subscription owned by this connector (free; prepaid by subscribe). */
  async op_mcp_event_unsubscribe({ cid, client, key_hash, id }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      await callerRecord(tx, { cid, client, key_hash }, now);
      const sub = await tx.get(`${SUB_PREFIX}${id}`);
      assert(sub && sub.cid === cid, 'not_found', 'Event subscription not found', 404);
      await tx.delete(`${SUB_PREFIX}${id}`);
      await this.audit(tx, now, 'mcp_events.unsubscribed', { id, cid });
      return { subscriptionId: id, unsubscribed: true };
    });
  }

  /** List live subscriptions owned by this connector (never returns secrets). */
  async op_mcp_event_list({ cid, client, key_hash, price }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      const record = await callerRecord(tx, { cid, client, key_hash }, now);
      if (price) await chargeConnector(tx, cid, record, { kind: 'read', amount: price }, now);
      return { record, subscriptions: (await liveSubs(tx, cid, now)).map(visibleSub) };
    });
  }
}

/** Delete every MCP Event subscription bound to a revoked connector record. */
export async function cancelConnectorSubscriptions(tx, cid) {
  const drop = [];
  for (const [key, sub] of await tx.list({ prefix: SUB_PREFIX })) {
    if (sub?.cid === cid) drop.push(key);
  }
  if (drop.length) await tx.delete(drop);
  return drop.length;
}
