import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { checkEventGrants, MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR } from '../../services/mcp-events.js';

const SUB_PREFIX = 'mcpsub:';

function usable(record, { client, key_hash }, now) {
  if (!record || record.purpose !== 'connector' || record.revoked_at || record.exp * 1000 <= now) return false;
  return key_hash ? record.agent_key?.hash === key_hash : !record.agent_key && record.client === client;
}

const visibleSub = s => ({
  subscriptionId: s.id,
  url: s.url,
  events: s.events,
  filter: s.filter,
  createdAt: new Date(s.created_at).toISOString(),
  expiresAt: new Date(s.expires_at).toISOString(),
  refreshBefore: new Date(s.refresh_before).toISOString()
});

async function chargeConnector(tx, record, cid, kind, price, now) {
  const cap = record.agent_key?.cap ?? null;
  let spend = null;
  if (cap !== null && price) {
    const month = new Date(now).toISOString().slice(0, 7);
    spend = record.agent_key.spend?.month === month ? record.agent_key.spend : { month, microdollars: 0 };
    assert(spend.microdollars + price <= cap, 'agent_key_cap_reached', `This agent key has spent ${spend.microdollars} of its ${cap} µ$ cap for ${month}; raise the cap or wait for next month`, 402);
  }
  const paid = price ? await charge(tx, { kind, amount: price, aggregate: true }, now) : { charged: 0 };
  if (spend && paid.charged) {
    record.agent_key = { ...record.agent_key, spend: { month: spend.month, microdollars: spend.microdollars + paid.charged } };
    await tx.put(`cred:${cid}`, record);
  }
  return paid.charged;
}

/**
 * MCP Event subscriptions bound to a connector record (STATUS B17 VX4(c) OA4). Mixed into
 * AccountDO. Secrets are sealed write-only blobs and are never returned or logged.
 */
export class AccountMcpEvents {
  /** Check connector grants, subscription cap and reserve the subscribe fee before the challenge POST. */
  async op_mcp_event_prepare({ cid, client, key_hash, events, price }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      const checked = checkEventGrants(record, events);
      if (!checked.ok) {
        const status = checked.code === 'invalid_events' ? 400 : 403;
        assert(false, checked.code, checked.message, status, checked.missing ? { missing: checked.missing, granted: checked.granted } : undefined);
      }
      let liveCount = 0;
      for (const sub of (await tx.list({ prefix: SUB_PREFIX })).values()) {
        if (sub.cid === cid && sub.expires_at > now) liveCount++;
      }
      assert(liveCount < MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR, 'too_many_subscriptions', `At most ${MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR} active event subscriptions per connection`, 409);
      const charged = await chargeConnector(tx, record, cid, 'trust_change', price, now);
      return { record, types: checked.types, charged };
    });
  }

  /** Store a verified subscription after the callback answered the signed challenge. */
  async op_mcp_event_store({ cid, client, key_hash, id, url, events, filter, sealed_secret, ttl_seconds }, now) {
    return this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      let liveCount = 0;
      for (const sub of (await tx.list({ prefix: SUB_PREFIX })).values()) {
        if (sub.cid === cid && sub.expires_at > now) liveCount++;
      }
      assert(liveCount < MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR, 'too_many_subscriptions', `At most ${MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR} active event subscriptions per connection`, 409);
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
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      const sub = await tx.get(`${SUB_PREFIX}${id}`);
      assert(sub && sub.cid === cid && sub.expires_at > now, 'not_found', 'Event subscription not found or expired', 404);
      await chargeConnector(tx, record, cid, 'renew', price, now);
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
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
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
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      if (price) await chargeConnector(tx, record, cid, 'read', price, now);
      const subscriptions = [];
      for (const sub of (await tx.list({ prefix: SUB_PREFIX })).values()) {
        if (sub.cid === cid && sub.expires_at > now) subscriptions.push(visibleSub(sub));
      }
      return { record, subscriptions };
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
