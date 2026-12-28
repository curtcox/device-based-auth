import { assert, readJson, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { digest, signToken } from '../auth/tokens.js';
import { randomId } from '../utils/ids.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { allocateStatus } from '../services/credentials.js';
import { connectorSites, CONNECTOR_TOKEN_SECONDS, connectorActions, connectorToken } from '../services/connectors.js';
import { appWebsites, REGISTER_APPS, siteGrants } from '../services/app-websites.js';
import { issuerName } from '../services/issuer.js';
import { AGENT_KEY_PREFIX, COMPOSITE_TOOLS, GATEWAY_SITE_TOOLS, balanceTools, callSiteTool, explainSetup, gatewayCaller, joinedBalances, gatewayPolicy, gatewayResource, gatewayTools } from '../services/gateway.js';
import { GATEWAY_TASK_METHODS, handleGatewayTaskCall, handleGatewayTaskMethod } from './gateway-tasks.js';
import { planSteps, planOutline, quotePlan } from '../services/gateway-quote.js';
import { callerProof, connectionRefusal, JSON_HEADERS, methodNotFound, rpcError, rpcReply, toolError, unauthorized } from './gateway-rpc.js';
import { GATEWAY_APP_URIS, listMcpAppResources, readMcpAppResource } from '../services/mcp-apps.js';

/** RFC 9728 metadata for the gateway resource. */
export function gatewayResourceMetadata(env) {
  return new Response(JSON.stringify({
    resource: gatewayResource(env), authorization_servers: [issuerName(env)], scopes_supported: connectorSites(env).flatMap(({ site }) => site.catalog.map(e => e.action).filter(a => a !== `${site.namespace}:session`)),
    bearer_methods_supported: ['header'], resource_name: `devicebasedauth.org gateway (${connectorSites(env).map(s => s.site.namespace).join(', ')})`, resource_documentation: `${env.APP_ORIGIN}/docs/#agents`
  }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
}

// Methods answered without asking the account anything.
const STATIC_METHODS = {
  initialize: id => rpcReply(id, { protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, tasks: { list: {}, cancel: {}, requests: { tools: { call: {} } } } }, serverInfo: { name: 'devicebasedauth-gateway', version: '0.1.0' } }),
  ping: id => rpcReply(id, {}),
  'resources/list': id => rpcReply(id, { resources: listMcpAppResources(GATEWAY_APP_URIS) }),
  'resources/read'(id, params) {
    const resource = readMcpAppResource(params?.uri, GATEWAY_APP_URIS);
    return resource ? rpcReply(id, resource) : rpcError(id, -32002, 'Resource not found');
  }
};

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
  const { id, method, params } = message;
  if (id === undefined) return new Response(null, { status: 202 });
  if (Object.hasOwn(STATIC_METHODS, method)) return STATIC_METHODS[method](id, params);
  if (GATEWAY_TASK_METHODS.has(method)) return handleGatewayTaskMethod(env, caller, message);
  if (method === 'tools/list') return listTools(env, caller, id);
  return method === 'tools/call' ? callTool(env, caller, message) : methodNotFound(id);
}

/** Check the caller's connection record and charge `count` × `kind` for what it asks. */
async function chargeConnection(env, caller, kind, { count = 1, need } = {}) {
  return rpc(env.ACCOUNTS, caller.account, 'connector-gateway', { ...await callerProof(caller), kind, price: price(kind) * count, ...(need ? { need } : {}) });
}

async function listTools(env, caller, id) {
  try { return rpcReply(id, { tools: gatewayTools((await chargeConnection(env, caller, 'read')).record) }); }
  catch (error) {
    const refused = connectionRefusal(env, caller, id, error);
    if (refused) return refused;
    if (error instanceof ApiError && error.status === 402) return rpcError(id, -32000, error.message);
    throw error;
  }
}

/** Charge for a call; `refused` is the answer when the connection or the balance does not allow it. */
async function chargeCall(env, caller, id, name, kind, options) {
  try { return await chargeConnection(env, caller, kind, options); } catch (error) {
    const refused = connectionRefusal(env, caller, id, error, name) ?? (error instanceof ApiError && error.status === 402 ? codedError(id, error) : null);
    if (refused) return { refused };
    throw error;
  }
}

const codedError = (id, error) => toolError(id, { error: error.message, code: error.code });
const structured = (id, data) => rpcReply(id, { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false });

/**
 * One gateway_call per site asked, charged together before any site is called (and counted
 * against an agent key's cap, like any site call). Returns the refusal, or null.
 */
async function chargeSiteCalls({ env, caller, id }, count) {
  if (!count) return null;
  try { await chargeConnection(env, caller, 'gateway_call', { count }); return null; } catch (error) {
    if (error instanceof ApiError && error.status === 402) return codedError(id, error);
    throw error;
  }
}

// Tools the gateway answers itself, once their read is charged and the connection's record found.
const COMPOSITES = {
  explain_setup: ({ env, id, record }) => structured(id, explainSetup(record, env)),
  async joined_balances(call) {
    const { env, caller, id, record } = call;
    const tools = balanceTools(record);
    return await chargeSiteCalls(call, tools.length) ?? structured(id, await joinedBalances(env, caller.account, record, tools));
  },
  async quote_plan(call) {
    const { env, caller, id, record, args } = call;
    let plan;
    try { plan = planOutline(record, planSteps(args)); } catch (error) {
      if (error instanceof ApiError) return codedError(id, error);
      throw error;
    }
    const count = plan.toAsk.length;
    return await chargeSiteCalls(call, count) ?? structured(id, { ...await quotePlan(env, caller.account, record, plan), quote_cost_microdollars: price('read') + price('gateway_call') * count });
  }
};

async function callTool(env, caller, message) {
  const { id, params } = message;
  const name = params?.name;
  const siteTool = GATEWAY_SITE_TOOLS.find(t => t.name === name);
  if (!siteTool && !COMPOSITE_TOOLS.some(t => t.name === name)) return rpcError(id, -32602, 'Unknown tool');
  if (params.task !== undefined) return handleGatewayTaskCall(env, caller, message, siteTool);
  const { record, refused } = siteTool
    ? await chargeCall(env, caller, id, name, 'gateway_call', { need: { site: siteTool.site, actions: siteTool.scopes } })
    : await chargeCall(env, caller, id, name, 'read');
  if (refused) return refused;
  if (!siteTool) return COMPOSITES[name]({ env, caller, id, record, args: params.arguments });
  const args = params.arguments ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object');
  return rpcReply(id, await callSiteTool(env, caller.account, record, { tool: siteTool, args }));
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
 * …], days?, monthly_cap_microdollars?, app_websites?, app_websites_shared? } creates one (recent sign-in; issue price) and returns the key once; POST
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
  const websites = appWebsites(body);
  assert(!websites.length || body.actions.includes(REGISTER_APPS), 'invalid_app_websites', `app_websites goes with ${REGISTER_APPS}`);
  const cid = randomId('crd');
  const key = await signToken(AGENT_KEY_PREFIX, { a: auth.account, c: cid, n: randomId('k', 16) }, env.TOKEN_SIGNING_KEY);
  const created = await rpc(env.ACCOUNTS, auth.account, 'agent-key-create', { cid, name, aud: entries.map(e => e.site), grants: entries.flatMap(e => siteGrants(e.actions, { websites })), days: days(body.days), cap: cap(body.monthly_cap_microdollars), hash: await digest(key), status: await allocateStatus(env), price: price('issue') });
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
