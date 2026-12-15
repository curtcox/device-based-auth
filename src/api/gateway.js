import { assert, readJson, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { digest, signToken } from '../auth/tokens.js';
import { randomId } from '../utils/ids.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { allocateStatus } from '../services/credentials.js';
import { CONNECTOR_SITES, connectorSites, CONNECTOR_TOKEN_SECONDS, connectorActions, connectorToken } from '../services/connectors.js';
import { issuerName } from '../services/issuer.js';
import { scopeChallenge, stepUpScope } from '../auth/step-up.js';
import { AGENT_KEY_PREFIX, COMPOSITE_TOOLS, GATEWAY_SITE_TOOLS, balanceTools, callSiteTool, explainSetup, gatewayCaller, joinedBalances, gatewayMetadataUrl, gatewayPolicy, gatewayResource, gatewayTools } from '../services/gateway.js';
import { GATEWAY_EVENT_METHODS, handleGatewayEventMethod } from './gateway-events.js';
import { GATEWAY_TASK_METHODS, handleGatewayTaskCall, handleGatewayTaskMethod } from './gateway-tasks.js';
import { planSteps, planOutline, quotePlan } from '../services/gateway-quote.js';
import { GATEWAY_APP_URIS, listMcpAppResources, readMcpAppResource } from '../services/mcp-apps.js';

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const rpcReply = (id, result) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: JSON_HEADERS });
const rpcError = (id, code, message) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), { headers: JSON_HEADERS });
/** Every site action a connection can be granted (the sites' catalogs, less their sessions). */
const GRANTABLE = new Set(CONNECTOR_SITES.flatMap(({ site }) => site.catalog.map(e => e.action).filter(a => a !== `${site.namespace}:session`)));
const unauthorized = (env, presented) => new Response(JSON.stringify({ error: 'Authentication required', code: 'auth_required' }), { status: 401, headers: { ...JSON_HEADERS, 'WWW-Authenticate': `Bearer resource_metadata="${gatewayMetadataUrl(env)}"${presented ? ', error="invalid_token"' : ''}` } });

/** RFC 9728 metadata for the gateway resource. */
export function gatewayResourceMetadata(env) {
  return new Response(JSON.stringify({
    resource: gatewayResource(env), authorization_servers: [issuerName(env)], scopes_supported: connectorSites(env).flatMap(({ site }) => site.catalog.map(e => e.action).filter(a => a !== `${site.namespace}:session`)),
    bearer_methods_supported: ['header'], resource_name: `devicebasedauth.org gateway (${connectorSites(env).map(s => s.site.namespace).join(', ')})`, resource_documentation: `${env.APP_ORIGIN}/docs/#agents`
  }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
}

/**
 * POST /mcp/all (task B17 VX8): stateless Streamable HTTP. initialize and ping check only the
 * token's signature; tools/list and explain_setup check the record and cost a read (joined_balances
 * and quote_plan too, plus one gateway_call per site they ask); a site tool
 * checks the record, charges gateway_call, then proxies (the charge stands if the site fails).
 */
export async function gateway(request, env) {
  const origin = request.headers.get('Origin'); assert(!origin || origin === env.APP_ORIGIN, 'invalid_origin', 'Origin is not allowed', 403);
  const header = request.headers.get('Authorization');
  const caller = await gatewayCaller(env, header, request);
  if (!caller) return unauthorized(env, Boolean(header));
  const message = await readJson(request, 65536);
  assert(message.jsonrpc === '2.0' && typeof message.method === 'string', 'invalid_rpc', 'Invalid JSON-RPC message');
  if (message.id === undefined) return new Response(null, { status: 202 });
  if (message.method === 'initialize') return rpcReply(message.id, { protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, events: { subscribe: true, refresh: true }, tasks: { list: {}, cancel: {}, requests: { tools: { call: {} } } } }, serverInfo: { name: 'devicebasedauth-gateway', version: '0.1.0' } });
  if (message.method === 'ping') return rpcReply(message.id, {});
  if (message.method === 'resources/list') return rpcReply(message.id, { resources: listMcpAppResources(GATEWAY_APP_URIS) });
  if (message.method === 'resources/read') {
    const resource = readMcpAppResource(message.params?.uri, GATEWAY_APP_URIS);
    if (!resource) return rpcError(message.id, -32002, 'Resource not found');
    return rpcReply(message.id, resource);
  }
  if (GATEWAY_EVENT_METHODS.has(message.method)) return handleGatewayEventMethod(env, caller, message, unauthorized);
  if (GATEWAY_TASK_METHODS.has(message.method)) return handleGatewayTaskMethod(env, caller, message, unauthorized);
  if (!['tools/list', 'tools/call'].includes(message.method)) return rpcError(message.id, -32601, 'Method not found');
  const name = message.params?.name;
  const siteTool = message.method === 'tools/call' ? GATEWAY_SITE_TOOLS.find(t => t.name === name) : null;
  if (message.method === 'tools/call' && !siteTool && !COMPOSITE_TOOLS.some(t => t.name === name)) return rpcError(message.id, -32602, 'Unknown tool');
  if (message.method === 'tools/call' && message.params?.task !== undefined) return handleGatewayTaskCall(env, caller, message, siteTool, unauthorized);
  const op = siteTool ? 'gateway_call' : 'read';
  let found;
  try {
    found = await rpc(env.ACCOUNTS, caller.account, 'connector-gateway', { cid: caller.cid, ...(caller.key ? { key_hash: await digest(caller.key) } : { client: await digest(caller.client) }), kind: op, price: price(op), ...(siteTool ? { need: { site: siteTool.site, actions: siteTool.scopes } } : {}) });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return unauthorized(env, true);
    if (error instanceof ApiError && error.code === 'insufficient_scope') {
      const { missing = [], granted = [] } = error.details ?? {};
      // An OAuth client can send the owner back to consent for what is missing, if it can be
      // granted at all; an agent key or an action no connection can hold gets a tool error.
      if (!caller.key && missing.every(a => GRANTABLE.has(a))) return scopeChallenge({ metadata: gatewayMetadataUrl(env), scope: stepUpScope(granted, missing), description: `${name} needs ${missing.join(', ')}`, headers: { 'Access-Control-Allow-Origin': '*' } });
      const why = missing.every(a => GRANTABLE.has(a)) ? `${error.message}; create an agent key that includes ${missing.join(', ')}` : `${name} is not available through devicebasedauth.org (it needs ${missing.join(', ')}, which only the site itself grants)`;
      return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify({ error: why, code: 'insufficient_scope', missing }) }], isError: true });
    }
    if (error instanceof ApiError && error.code === 'site_not_connected') return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify({ error: error.message, code: error.code }) }], isError: true });
    if (error instanceof ApiError && error.status === 402 && message.method === 'tools/list') return rpcError(message.id, -32000, error.message);
    if (error instanceof ApiError && error.status === 402) return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify({ error: error.message, code: error.code }) }], isError: true });
    throw error;
  }
  const { record } = found;
  if (message.method === 'tools/list') return rpcReply(message.id, { tools: gatewayTools(record) });
  // One gateway_call per site asked, charged together before any site is called (and counted
  // against an agent key's cap, like any site call).
  const chargeSiteCalls = async count => {
    if (!count) return null;
    try { await rpc(env.ACCOUNTS, caller.account, 'connector-gateway', { cid: caller.cid, ...(caller.key ? { key_hash: await digest(caller.key) } : { client: await digest(caller.client) }), kind: 'gateway_call', price: price('gateway_call') * count }); } catch (error) {
      if (error instanceof ApiError && error.status === 402) return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify({ error: error.message, code: error.code }) }], isError: true });
      throw error;
    }
    return null;
  };
  const structured = data => rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false });
  if (name === 'joined_balances') {
    const tools = balanceTools(record);
    const refused = await chargeSiteCalls(tools.length);
    if (refused) return refused;
    return structured(await joinedBalances(env, caller.account, record, tools));
  }
  if (name === 'quote_plan') {
    let plan;
    try { plan = planOutline(record, planSteps(message.params?.arguments)); } catch (error) {
      if (error instanceof ApiError) return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify({ error: error.message, code: error.code }) }], isError: true });
      throw error;
    }
    const refused = await chargeSiteCalls(plan.toAsk.length);
    if (refused) return refused;
    return structured({ ...await quotePlan(env, caller.account, record, plan), quote_cost_microdollars: price('read') + price('gateway_call') * plan.toAsk.length });
  }
  if (!siteTool) return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify(explainSetup(record, env)) }], structuredContent: explainSetup(record, env), isError: false });
  const args = message.params?.arguments ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) return rpcError(message.id, -32602, 'arguments must be an object');
  return rpcReply(message.id, await callSiteTool(env, caller.account, record, siteTool, args));
}

/** GET /api/v1/gateway/policy?host=managed-agents|responses|codex|foundry|adk|agents-api (free). */
export function gatewayPolicyRoute(request) {
  const host = new URL(request.url).searchParams.get('host');
  const policy = gatewayPolicy(host);
  assert(policy, 'invalid_host', 'host must be managed-agents, responses, codex, foundry, adk or agents-api');
  return Response.json(policy, { headers: { 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
}

const MAX_DAYS = 90; const DEFAULT_DAYS = 30;
/** An agent key's monthly cap in µ$ (null: none), at most $1,000. */
const MAX_CAP = 1_000_000_000;
const cap = value => {
  if (value === undefined || value === null) return null;
  assert(Number.isInteger(value) && value >= 1 && value <= MAX_CAP, 'invalid_cap', `monthly_cap_microdollars must be a whole number from 1 to ${MAX_CAP}, or null`);
  return value;
};
const days = value => {
  if (value === undefined) return DEFAULT_DAYS;
  assert(Number.isInteger(value) && value >= 1 && value <= MAX_DAYS, 'invalid_days', `days must be a whole number from 1 to ${MAX_DAYS}`);
  return value;
};

/**
 * Agent keys (task B17 VX9, AN5/OA5): GET lists; POST { name, actions: ["hashbin:content:write",
 * …], days?, monthly_cap_microdollars? } creates one (recent sign-in; issue price) and returns the key once; POST
 * …/:cid/renew { days? } extends it (renew price). Revoke with DELETE /api/v1/credentials/:cid.
 */
export async function agentKeys(route, request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'agent-key-list');
  const body = await readJson(request, 8192);
  if (route.params.cid) {
    assert(/^crd_[0-9A-Za-z]{8,32}$/.test(route.params.cid), 'not_found', 'Agent key not found', 404);
    return rpc(env.ACCOUNTS, auth.account, 'agent-key-renew', { cid: route.params.cid, days: days(body.days), ...('monthly_cap_microdollars' in body ? { cap: cap(body.monthly_cap_microdollars) } : {}), price: price('renew') });
  }
  requireRecentSignIn(auth, 'create an agent key');
  const name = String(body.name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80);
  assert(name, 'invalid_name', 'name is required');
  assert(Array.isArray(body.actions) && body.actions.length >= 1 && body.actions.length <= 64 && body.actions.every(a => typeof a === 'string'), 'invalid_actions', 'actions must list site actions such as hashbin:content:write');
  const entries = connectorSites(env).map(({ site }) => {
    const mine = body.actions.filter(a => a.startsWith(`${site.namespace}:`));
    return mine.length ? { site: site.name, actions: connectorActions(site, mine.join(' ')) } : null;
  }).filter(Boolean);
  assert(entries.flatMap(e => e.actions).length === new Set(body.actions).size, 'invalid_actions', `actions must be actions of ${connectorSites(env).map(s => s.site.name).join(', ')}`);
  const cid = randomId('crd');
  const key = await signToken(AGENT_KEY_PREFIX, { a: auth.account, c: cid, n: randomId('k', 16) }, env.TOKEN_SIGNING_KEY);
  const created = await rpc(env.ACCOUNTS, auth.account, 'agent-key-create', { cid, name, aud: entries.map(e => e.site), grants: entries.map(e => ({ actions: e.actions })), days: days(body.days), cap: cap(body.monthly_cap_microdollars), hash: await digest(key), status: await allocateStatus(env), price: price('issue') });
  return { ...created, key, gateway: gatewayResource(env) };
}

/**
 * POST /api/v1/agent-keys/exchange (task B17 VX9): an agent key (Bearer dbag_…) trades for a
 * connector token for one site it reaches ({ site } or { resource }, the site's MCP URL), so an
 * agent can call that site's own MCP server directly, as an OAuth connector does, without the
 * gateway. The token is the one an OAuth connector refreshes into: an hour, that site's actions
 * only, revoked with the key. Charged `token` and counted against the key's monthly cap.
 */
export async function agentKeyExchange(request, env) {
  const caller = await gatewayCaller(env, request.headers.get('Authorization'));
  const refuse = () => new Response(JSON.stringify({ error: 'An agent key (Authorization: Bearer dbag_…) is required', code: 'invalid_token' }), { status: 401, headers: { ...JSON_HEADERS, 'WWW-Authenticate': 'Bearer error="invalid_token"' } });
  if (!caller?.key) return refuse();
  const body = await readJson(request, 4096);
  const target = connectorSites(env).find(({ site, resources }) => site.name === body.site || resources.includes(body.resource));
  assert(target, 'invalid_target', `Name one site: site ${connectorSites(env).map(s => s.site.name).join(', ')}, or its MCP URL as resource`);
  let found;
  try {
    found = await rpc(env.ACCOUNTS, caller.account, 'connector-gateway', { cid: caller.cid, key_hash: await digest(caller.key), kind: 'token', price: price('token'), need: { site: target.site.name, actions: [] } });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return refuse();
    throw error;
  }
  const accessToken = await connectorToken(env, caller.account, found.record, target.site.name);
  return Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: CONNECTOR_TOKEN_SECONDS, site: target.site.name, resource: target.resources[0], cost_microdollars: found.charged }, { headers: { 'Cache-Control': 'no-store' } });
}
