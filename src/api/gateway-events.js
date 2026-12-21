/**
 * MCP Events JSON-RPC handlers on POST /mcp/all (task B17 VX4(c) OA4):
 * server/discover, events/list, events/subscribe, events/refresh, events/unsubscribe.
 */
import { ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { randomId } from '../utils/ids.js';
import { seal } from '../services/sealing.js';
import { gatewayTools } from '../services/gateway.js';
import {
  cleanEventCallbackUrl, cleanEventFilter, cleanEventSecret, cleanEventTtl,
  gatewayEvents, sendSubscriptionChallenge
} from '../services/mcp-events.js';
import { askForScope, callerProof, paramsOf, requestRefusal, rpcError, rpcReply, unauthorized } from './gateway-rpc.js';

const SUB_ID = /^msub_[0-9A-Za-z]{8,32}$/;

function handleError(env, caller, { id }, error) {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 401) return unauthorized(env, true);
  if (error.code === 'insufficient_scope') {
    const { missing = [], granted = [] } = error.details ?? {};
    if (!caller.key && missing.length) return askForScope(env, 'events/subscribe', { missing, granted });
    return rpcError(id, -32003, error.message, { code: 'insufficient_scope', missing });
  }
  if (error.status === 503) return rpcError(id, -32000, error.message, { code: error.code });
  return requestRefusal(id, error);
}

// Each method: ({ env, caller, id, params, identity }) => Response, where `identity` proves the caller's connection.
async function listEvents({ env, caller, identity }) {
  const { record, subscriptions } = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-list', { ...identity, price: price('read') });
  return { record, subscriptions, events: gatewayEvents(record) };
}

async function subscribe({ env, caller, id, params, identity }) {
  if (!env.GATE_SEALING_KEYS) return rpcError(id, -32000, 'Event subscriptions are unavailable on this server (no sealing key configured)', { code: 'events_unavailable' });
  const url = cleanEventCallbackUrl(params.url, { env, clientId: caller.client });
  const filter = cleanEventFilter(params.filter);
  const ttl = cleanEventTtl(params.ttl_seconds);
  const { secret, generated } = cleanEventSecret(params.secret);
  const prepared = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-prepare', { ...identity, events: params.events, price: price('trust_change') });
  const sub = randomId('msub', 16);
  const challenge = await sendSubscriptionChallenge(env, { id: sub, url, secret });
  if (!challenge.ok) return rpcError(id, -32001, `Event callback challenge failed: ${challenge.reason}`, { code: 'challenge_failed' });
  const sealed_secret = await seal(env, { account: caller.account, gateId: `mcpsub:${sub}` }, new TextEncoder().encode(secret));
  const stored = await rpc(env.ACCOUNTS, caller.account, 'mcp-event-store', { ...identity, id: sub, url, events: prepared.types, filter, sealed_secret, ttl_seconds: ttl });
  return rpcReply(id, { ...stored, ...(generated ? { secret } : {}) });
}

/** A method about one subscription, answered by the account operation `run` calls. */
const oneSubscription = run => async call => {
  const { id, params } = call;
  if (!SUB_ID.test(params.subscriptionId || '')) return rpcError(id, -32602, 'subscriptionId is required', { code: 'invalid_subscription_id' });
  return rpcReply(id, await run(call, params.subscriptionId));
};

const METHODS = {
  async 'server/discover'(call) {
    const { record, events } = await listEvents(call);
    return rpcReply(call.id, { tools: gatewayTools(record), events });
  },
  async 'events/list'(call) {
    const { subscriptions, events } = await listEvents(call);
    return rpcReply(call.id, { events, subscriptions });
  },
  'events/subscribe': subscribe,
  'events/refresh': oneSubscription(({ env, caller, params, identity }, sub) => rpc(env.ACCOUNTS, caller.account, 'mcp-event-refresh', { ...identity, id: sub, ttl_seconds: cleanEventTtl(params.ttl_seconds), price: price('renew') })),
  'events/unsubscribe': oneSubscription(({ env, caller, identity }, sub) => rpc(env.ACCOUNTS, caller.account, 'mcp-event-unsubscribe', { ...identity, id: sub }))
};

export const GATEWAY_EVENT_METHODS = new Set(Object.keys(METHODS));

/** Handle one MCP Events JSON-RPC method on POST /mcp/all. */
export async function handleGatewayEventMethod(env, caller, message) {
  try {
    const identity = await callerProof(caller);
    return await METHODS[message.method]({ env, caller, id: message.id, params: paramsOf(message), identity });
  } catch (error) {
    return handleError(env, caller, message, error);
  }
}
