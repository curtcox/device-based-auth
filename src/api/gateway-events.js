/**
 * MCP Events JSON-RPC handlers on POST /mcp/all (STATUS B17 VX4(c) OA4):
 * server/discover, events/list, events/subscribe, events/refresh, events/unsubscribe.
 */
import { ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { digest } from '../auth/tokens.js';
import { randomId } from '../utils/ids.js';
import { seal } from '../services/sealing.js';
import { scopeChallenge, stepUpScope } from '../auth/step-up.js';
import { gatewayMetadataUrl, gatewayTools } from '../services/gateway.js';
import {
  cleanEventCallbackUrl, cleanEventFilter, cleanEventSecret, cleanEventTtl,
  gatewayEvents, sendSubscriptionChallenge
} from '../services/mcp-events.js';

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const rpcReply = (id, result) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: JSON_HEADERS });
const rpcError = (id, code, message, data) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }), { headers: JSON_HEADERS });
const SUB_ID = /^msub_[0-9A-Za-z]{8,32}$/;

export const GATEWAY_EVENT_METHODS = new Set(['server/discover', 'events/list', 'events/subscribe', 'events/refresh', 'events/unsubscribe']);

async function authArgs(caller) {
  return { cid: caller.cid, ...(caller.key ? { key_hash: await digest(caller.key) } : { client: await digest(caller.client) }) };
}

function handleError(env, caller, message, error, unauthorized) {
  if (error instanceof ApiError && error.status === 401) return unauthorized(env, true);
  if (error instanceof ApiError && error.code === 'insufficient_scope') {
    const { missing = [], granted = [] } = error.details ?? {};
    if (!caller.key && missing.length) {
      return scopeChallenge({ metadata: gatewayMetadataUrl(env), scope: stepUpScope(granted, missing), description: `events/subscribe needs ${missing.join(', ')}`, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    return rpcError(message.id, -32003, error.message, { code: 'insufficient_scope', missing });
  }
  if (error instanceof ApiError && error.status === 402) return rpcError(message.id, -32002, error.message, { code: error.code });
  if (error instanceof ApiError && error.status < 500) return rpcError(message.id, -32602, error.message, { code: error.code });
  if (error instanceof ApiError && error.status === 503) return rpcError(message.id, -32000, error.message, { code: error.code });
  throw error;
}

/** Handle one MCP Events JSON-RPC method on POST /mcp/all. */
export async function handleGatewayEventMethod(env, caller, message, unauthorized) {
  const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};
  try {
    const identity = await authArgs(caller);
    if (message.method === 'server/discover' || message.method === 'events/list') {
      const { record, subscriptions } = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-list', { ...identity, price: price('read') });
      const events = gatewayEvents(record);
      if (message.method === 'server/discover') return rpcReply(message.id, { tools: gatewayTools(record), events });
      return rpcReply(message.id, { events, subscriptions });
    }
    if (message.method === 'events/subscribe') {
      if (!env.GATE_SEALING_KEYS) return rpcError(message.id, -32000, 'Event subscriptions are unavailable on this server (no sealing key configured)', { code: 'events_unavailable' });
      const url = cleanEventCallbackUrl(params.url, { env, clientId: caller.client });
      const filter = cleanEventFilter(params.filter);
      const ttl = cleanEventTtl(params.ttl_seconds);
      const { secret, generated } = cleanEventSecret(params.secret);
      const prepared = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-prepare', { ...identity, events: params.events, price: price('trust_change') });
      const id = randomId('msub', 16);
      const challenge = await sendSubscriptionChallenge(env, { id, url, secret });
      if (!challenge.ok) return rpcError(message.id, -32001, `Event callback challenge failed: ${challenge.reason}`, { code: 'challenge_failed' });
      const sealed_secret = await seal(env, { account: caller.account, gateId: `mcpsub:${id}` }, new TextEncoder().encode(secret));
      const stored = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-store', { ...identity, id, url, events: prepared.types, filter, sealed_secret, ttl_seconds: ttl });
      return rpcReply(message.id, { ...stored, ...(generated ? { secret } : {}) });
    }
    if (message.method === 'events/refresh') {
      if (!SUB_ID.test(params.subscriptionId || '')) return rpcError(message.id, -32602, 'subscriptionId is required', { code: 'invalid_subscription_id' });
      const ttl = cleanEventTtl(params.ttl_seconds);
      const refreshed = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-refresh', { ...identity, id: params.subscriptionId, ttl_seconds: ttl, price: price('renew') });
      return rpcReply(message.id, refreshed);
    }
    if (message.method === 'events/unsubscribe') {
      if (!SUB_ID.test(params.subscriptionId || '')) return rpcError(message.id, -32602, 'subscriptionId is required', { code: 'invalid_subscription_id' });
      const done = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-unsubscribe', { ...identity, id: params.subscriptionId });
      return rpcReply(message.id, done);
    }
  } catch (error) {
    return handleError(env, caller, message, error, unauthorized);
  }
  return rpcError(message.id, -32601, 'Method not found');
}
