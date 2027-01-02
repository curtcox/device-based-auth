import { PUBLIC, SESSION, DEVICE, AUTHENTICATED, canAccess, paysForReads, requireDashboardUnlocked, requireSiteKeyRoute } from './auth/scopes.js';
import { requireAccess } from './auth/dba-net.js';
import { authenticate } from './auth/middleware.js';
import { identifyCalls, ownCallersOnly } from './auth/own-callers.js';
import { refuseSensitiveToAgents, withAgent } from './services/agent-traffic.js';
import { clerkWebhook } from './providers/sign-in/clerk-webhook.js';
import { joined } from './api/joined.js';
import { joinedEvents, joinedEventToken, joinedEventReceipt } from './api/joined-events.js';
import { JOINED_ROUTES } from './api/joined-routes.js';
import { RETIRED_ROUTES, retired } from './api/retired-routes.js';
import { ACCOUNT_DATA_ROUTES } from './api/account-data-routes.js';
import { labeledPriceList } from './utils/price-list.js';
import { accountExport } from './api/export.js';
import { GATE_ROUTES } from './api/gate-routes.js';
import { dryRunPrice } from './api/dry-run.js';
import { keys } from './api/keys.js';
import { caBundle } from './api/certificates.js';
import { AUDIENCE_ROUTES, AUDIENCE_HANDLERS } from './api/audience-routes.js';
import { CREDENTIAL_ROUTES, CREDENTIAL_HANDLERS } from './api/credential-routes.js';
import { ENROLLMENT_ROUTES, ENROLLMENT_HANDLERS } from './api/enrollment-routes.js';
import { OAUTH_ROUTES, OAUTH_HANDLERS } from './api/oauth-routes.js';
import { SIGN_UP_ROUTES, SIGN_UP_HANDLERS } from './api/sign-up-routes.js';
import { PAIRING_ROUTES, PAIRING_HANDLERS } from './api/pairing-routes.js';
import { accountSettings } from './api/settings.js';
import { gates, gateRequests, gateLinks } from './api/gates.js';
import { CIRCLE_ROUTES, CIRCLE_HANDLERS, circleReadBudget } from './api/circles.js';
import { CA_ROUTES, certificateAuthorities } from './api/certificate-authorities.js';
import { CHANGE_REQUEST_ROUTES, changeRequests } from './api/change-requests.js';
import { DEVICE_LINK_ROUTES, deviceLinks } from './api/device-links.js';
import { DEVICE_SIGN_IN_ROUTES, deviceSignIn } from './api/device-sign-in.js';
import { sessionConfirmation } from './api/readiness.js';
import { signInGates, dashboardSession, recoveryCodes, sessionReverify } from './api/sign-in-gates.js';
import { pushSubscriptions } from './api/push.js';
import { statusList, republishStatusLists, alertStatusCapacity } from './api/status.js';
import { addressLists, publishedAddressList } from './api/address-lists.js';
import { NAMED_LIST_ROUTES, namedLists, publishedNamedList } from './api/named-lists.js';
import { LOCATION_HANDOFF_ROUTES, locationHandoffs, locationHandoffUpload } from './api/location-handoffs.js';
import { inspect } from './api/inspect.js';
import { sitesDiscovery, siteDiscovery } from './services/site-discovery.js';
import { FIRST_PARTY } from './services/first-party.js';
import { frameAsset } from './api/frame.js';
import { mcp } from './api/mcp.js';
import { resourceMetadataUrl } from './api/mcp-oauth.js';
import { runCostMonitor, costMonitorDue, brakeActive } from './services/cost-monitor.js';
import { books } from './services/books.js';
import { errorResponse, assert, readJson } from './utils/errors.js';
import { rpc } from './utils/rpc.js';
import { price } from './utils/pricing.js';
import { REQUEST_LIMITS, DAILY_CRON_UTC_HOUR } from './utils/limits.js';
import { CORS, WORKER_PATHS, answersPreflight, withCors } from './utils/cors.js';
import { docsFeedback } from './api/docs-feedback.js';
import { VENDOR_ROUTES, VENDOR_HANDLERS, requireSettledPrices } from './api/vendor-routes.js';
import { health, jwksResponse, publicConfig, quote } from './api/service-info.js';
import { devDeposit, devFreshObject } from './api/dev-tools.js';
import { ACCOUNT_READ_HANDLERS } from './api/account-reads.js';
import { AccountDO as AccountObject } from './durable-objects/account-do.js';
import { StatusListDO as StatusListObject } from './durable-objects/status-list-do.js';
import { RegistryDO as RegistryObject } from './durable-objects/registry-do.js';
import { EnrollmentDO as EnrollmentObject } from './durable-objects/enrollment-do.js';
import { SafetyDO as SafetyObject } from './durable-objects/safety-do.js';
import { RosterDO as RosterObject } from './durable-objects/roster-do.js';
import { ProviderDO as ProviderObject } from './durable-objects/provider-do.js';

// Named in wrangler.toml; each answers only this Worker (auth/own-callers.js).
export const AccountDO = ownCallersOnly(AccountObject);
export const StatusListDO = ownCallersOnly(StatusListObject);
export const RegistryDO = ownCallersOnly(RegistryObject);
export const EnrollmentDO = ownCallersOnly(EnrollmentObject);
export const SafetyDO = ownCallersOnly(SafetyObject);
export const RosterDO = ownCallersOnly(RosterObject);
export const ProviderDO = ownCallersOnly(ProviderObject);

const V1 = '/api/v1';
// The route table is the only dispatch source: an undeclared endpoint cannot execute.
// `free: true` marks public routes stopped by the cost-safety brake. `billable` names the price a
// route charges; `?dry_run=1` on it quotes that price and does nothing else (master plan §7.1).
// `idempotent: true` marks routes that honour an Idempotency-Key: a retry with the same key
// returns what the first request made (src/idempotency.test.js).
// Per-route behaviour is declared here, never by comparing handler names (lint B2): `dashboard`
// ('unlocked-while-gated', 'open-outside-network'; requireDashboardUnlocked), `recovery: true`
// (accepts a recovery-renewal credential), `opens: true` (opens the account of a provider's
// sign-in that has none), `quote` (how a dry run prices it; api/dry-run.js), `readBudget: 'circle'`, `cors: 'always'` and `wwwAuthenticate: 'oauth-resource'` (/mcp),
// `siteKeys: true` (a key limited to some sites may use it though it names none),
// `lifecycle: true` (Graph lifecycle notifications); src/index.test.js checks their values.
export const API_ROUTES = [
  ...CIRCLE_ROUTES,
  ...CA_ROUTES,
  ...DEVICE_LINK_ROUTES, ...DEVICE_SIGN_IN_ROUTES,
  ...CHANGE_REQUEST_ROUTES,
  ...LOCATION_HANDOFF_ROUTES,
  { method: 'GET', path: '/.well-known/dba-site.json', access: PUBLIC, handler: 'site-discovery' },
  { method: 'GET', path: '/.well-known/dba-sites.json', access: PUBLIC, handler: 'sites-discovery' },
  { method: 'GET', path: '/health', access: PUBLIC, handler: 'health' },
  { method: 'GET', path: '/.well-known/jwks.json', access: PUBLIC, handler: 'jwks' },
  ...OAUTH_ROUTES,
  { method: 'GET', path: '/.well-known/dba-ca.pem', access: PUBLIC, handler: 'ca-bundle' },
  { method: 'GET', path: '/status/v1/lists/:shard', access: PUBLIC, handler: 'status-list' },
  { method: 'GET', path: '/status/v1/addresses/:id', access: PUBLIC, handler: 'published-address-list' },
  { method: 'GET', path: '/api/public/config', access: PUBLIC, handler: 'public-config' },
  { method: 'GET', path: `${V1}/quote`, access: PUBLIC, handler: 'quote', query: [{ name: 'op', in: 'query', required: true, schema: { type: 'string' } }] },
  { method: 'POST', path: `${V1}/inspect`, access: PUBLIC, handler: 'inspect', free: true },
  { method: 'POST', path: `${V1}/docs/feedback`, access: PUBLIC, handler: 'docs-feedback', free: true },
  { method: 'GET', path: `${V1}/docs/feedback`, access: SESSION, handler: 'docs-feedback' },
  ...ENROLLMENT_ROUTES,
  ...CREDENTIAL_ROUTES,
  ...JOINED_ROUTES,
  ...RETIRED_ROUTES,
  ...ACCOUNT_DATA_ROUTES,
  { method: 'GET', path: `${V1}/account`, access: 'account:read', handler: 'account' },
  { method: 'GET', path: `${V1}/account/settings`, access: SESSION, handler: 'account-settings' },
  { method: 'PATCH', path: `${V1}/account/settings`, access: SESSION, handler: 'account-settings' },
  { method: 'GET', path: `${V1}/push-subscriptions`, access: SESSION, handler: 'push-subscriptions' },
  { method: 'POST', path: `${V1}/push-subscriptions`, access: SESSION, handler: 'push-subscriptions' },
  { method: 'DELETE', path: `${V1}/push-subscriptions/:id`, access: SESSION, handler: 'push-subscriptions' },
  { method: 'GET', path: `${V1}/transactions`, access: 'transactions:read', handler: 'transactions' },
  { method: 'GET', path: `${V1}/audit`, access: 'transactions:read', handler: 'audit' },
  { method: 'GET', path: `${V1}/address-lists`, access: 'networks:read', handler: 'address-lists' },
  { method: 'POST', path: `${V1}/address-lists`, access: 'networks:write', handler: 'address-lists', billable: 'address_list', quote: 'address-list' },
  { method: 'GET', path: `${V1}/address-lists/:id`, access: 'networks:read', resource: 'id', handler: 'address-lists' },
  { method: 'PUT', path: `${V1}/address-lists/:id`, access: 'networks:write', resource: 'id', handler: 'address-lists', billable: 'address_list', quote: 'address-list' },
  { method: 'DELETE', path: `${V1}/address-lists/:id`, access: 'networks:write', resource: 'id', handler: 'address-lists' },
  ...NAMED_LIST_ROUTES,
  ...GATE_ROUTES,
  ...AUDIENCE_ROUTES,
  { method: 'GET', path: `${V1}/keys`, access: 'keys:read', handler: 'keys' },
  { method: 'POST', path: `${V1}/keys`, access: 'keys:write', handler: 'keys' },
  { method: 'DELETE', path: `${V1}/keys/:id`, access: 'keys:write', handler: 'keys' },
  { method: 'POST', path: `${V1}/dev/deposit`, access: SESSION, handler: 'dev-deposit' },
  { method: 'POST', path: `${V1}/dev/fresh-object`, access: SESSION, handler: 'dev-fresh-object' },
  ...SIGN_UP_ROUTES, ...PAIRING_ROUTES,
  { method: 'POST', path: '/mcp', access: AUTHENTICATED, handler: 'mcp', cors: 'always', wwwAuthenticate: 'oauth-resource' },
  { method: 'POST', path: '/webhooks/clerk', access: PUBLIC, handler: 'clerk-webhook' },
  ...VENDOR_ROUTES
];

/** Match declared routes with named segments (and an optional trailing *wildcard). */
export function matchRoute(method, path) {
  for (const route of API_ROUTES) {
    if (route.method !== method) continue;
    const names = [];
    const parts = route.path.split('/');
    const pattern = parts.map((part, i) => {
      if (part.startsWith('*') && i === parts.length - 1) { names.push(part.slice(1)); return '(.+)'; }
      if (part.startsWith(':')) { names.push(part.slice(1)); return '([^/]+)'; }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('/');
    const match = path.match(new RegExp(`^${pattern}$`));
    if (match) {
      try { return { ...route, params: Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(match[i + 1])])) }; } catch { return null; }
    }
  }
  return null;
}


/**
 * Callers see the paying account's balance only if they may read the account: a device whose
 * grants cover one site does not learn its owner's balance. Every payer here is auth.account.
 */
const seesBalance = auth => !!auth && canAccess(auth, 'account:read');

/**
 * Handlers of the routes declared in this file, keyed by route handler name. Every handler takes
 * `(route, request, env, auth)`; the other areas export maps of the same shape beside their routes.
 */
const CORE_HANDLERS = {
  ...ACCOUNT_READ_HANDLERS,
  'site-discovery': (route, request, env) => siteDiscovery(FIRST_PARTY[0], env),
  'sites-discovery': (route, request, env) => sitesDiscovery(env),
  joined: (route, request, env, auth) => joined(request, env, auth),
  'joined-events': (route, request, env, auth) => joinedEvents(request, env, auth),
  'joined-event-token': (route, request, env, auth) => joinedEventToken(request, env, auth),
  'joined-event-receipt': (route, request, env, auth) => joinedEventReceipt(request, env, auth),
  health: (route, request, env) => health(env),
  jwks: (route, request, env) => jwksResponse(env),
  'status-list': (route, request, env) => statusList(route, env),
  'published-address-list': (route, request, env) => publishedAddressList(route, env),
  'published-named-list': (route, request, env) => publishedNamedList(route, env),
  'public-config': (route, request, env) => publicConfig(env),
  quote: (route, request) => quote(request),
  inspect: (route, request, env) => inspect(request, env),
  'docs-feedback': (route, request, env, auth) => docsFeedback(request, env, auth),
  'ca-bundle': (route, request, env) => caBundle(env),
  cas: certificateAuthorities,
  'change-requests': changeRequests,
  'device-sign-in': (route, request, env, auth) => deviceSignIn(request, env, auth),
  'device-links': deviceLinks,
  'address-lists': addressLists,
  'named-lists': namedLists,
  'location-handoffs': locationHandoffs,
  'location-handoff-upload': (route, request, env) => locationHandoffUpload(request, env),
  gates,
  ...CIRCLE_HANDLERS, ...PAIRING_HANDLERS, ...SIGN_UP_HANDLERS,
  'gate-requests': gateRequests,
  'gate-links': (route, request, env) => gateLinks(route, request, env),
  'sign-in-gates': signInGates,
  'dashboard-session': dashboardSession,
  'recovery-codes': (route, request, env, auth) => recoveryCodes(request, env, auth),
  'session-confirmation': (route, request, env, auth) => sessionConfirmation(env, auth),
  'session-reverify': (route, request, env, auth) => sessionReverify(request, env, auth),
  'account-settings': accountSettings,
  'push-subscriptions': pushSubscriptions,
  keys,
  retired: (route, request, env) => retired(route, env),
  prices: (route, request, env) => labeledPriceList(env),
  books: (route, request, env) => books(request, env),
  export: (route, request, env, auth) => accountExport(request, env, auth),
  'dev-fresh-object': (route, request, env, auth) => devFreshObject(env, auth),
  'dev-deposit': (route, request, env, auth) => devDeposit(request, env, auth),
  mcp: (route, request, env, auth) => mcp(request, env, auth, (path, method, body) => {
    const inner = new Request(new URL(path, request.url), { method, headers: forwardHeaders(request), body: body === undefined ? undefined : JSON.stringify(body) });
    // The tool call acts as the caller already authenticated (and rate-limited) for /mcp.
    authenticated.set(inner, auth);
    return worker.fetch(inner, env);
  }, API_ROUTES),
  'clerk-webhook': (route, request, env) => clerkWebhook(request, env),
};

/** Merge per-area handler maps; a handler name claimed by two areas is a load-time error. */
function mergeHandlers(...maps) {
  const merged = {};
  for (const map of maps) for (const [name, fn] of Object.entries(map)) {
    if (Object.hasOwn(merged, name)) throw new Error(`Route handler ${name} is declared twice`);
    merged[name] = fn;
  }
  return Object.freeze(merged);
}

/** Every route's handler name resolves here (src/index.test.js checks both directions). */
export const HANDLERS = mergeHandlers(CORE_HANDLERS, CREDENTIAL_HANDLERS, ENROLLMENT_HANDLERS, OAUTH_HANDLERS, AUDIENCE_HANDLERS, VENDOR_HANDLERS);

function handle(route, request, env, auth) {
  const run = Object.hasOwn(HANDLERS, route.handler) ? HANDLERS[route.handler] : null;
  assert(run, 'not_found', 'Not found', 404);
  return run(route, request, env, auth);
}

// Requests made inside this Worker for an MCP tool call, mapped to the caller's authentication.
// Only code holding the Request object can add one, so no client can claim an entry.
const authenticated = new WeakMap();

function forwardHeaders(request) {
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': request.headers.get('Idempotency-Key') || crypto.randomUUID() };
  for (const name of ['Authorization', 'DPoP', 'CF-Connecting-IP']) if (request.headers.get(name)) headers[name] = request.headers.get(name);
  return headers;
}

/** What a request cost and, when the caller may see it, the balance left (both names of each header). */
function moneyHeaders(cost, balance) {
  return {
    'X-DBA-Cost-Microdollars': String(cost), 'X-Cost-Microdollars': String(cost),
    ...(balance === undefined ? {} : { 'X-DBA-Balance-Microdollars': String(balance), 'X-Balance-Microdollars': String(balance) })
  };
}

const meteredRead = (request, auth) => request.method === 'GET' && paysForReads(auth);

/** Limits that apply before anything is looked up: requests per address, and the idempotency key's size. */
async function admit(request, env, path) {
  if (env.PUBLIC_LIMITER && (WORKER_PATHS.some(p => path.startsWith(p)) || path.startsWith('/mcp'))) {
    const limit = await env.PUBLIC_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'local' });
    assert(limit.success, 'rate_limited', 'Request rate exceeded', 429);
  }
  const idempotency = request.headers.get('Idempotency-Key');
  assert(!idempotency || idempotency.length <= 128, 'invalid_idempotency_key', 'Idempotency-Key must be at most 128 characters');
}

/** Who is asking, once they are known to be allowed on this route (null: a public route's anonymous caller). */
async function authorizedCaller(route, request, env) {
  let auth = authenticated.get(request) ?? null;
  if (!auth && route.access !== PUBLIC) auth = await authenticate(request, env, { anyAudience: route.access === DEVICE || route.access === AUTHENTICATED, recovery: route.recovery, opens: route.opens });
  const named = route.bodyResource ? await bodyResource(request, route.bodyResource, env) : undefined;
  await requireAccess(env, auth, route.access, route.resource ? route.params[route.resource] : named);
  requireSiteKeyRoute(auth, route);
  // The dashboard's network rule and its sign-in gate (task B7): see requireDashboardUnlocked.
  requireDashboardUnlocked(auth, route);
  return auth;
}

/** Authentication normally checks the caller's request limit in the same call (auth.rated). */
async function limitCaller(env, auth) {
  if (!auth || auth.rated) return;
  await rpc(env.ACCOUNTS, auth.account, 'rate-limit', { id: auth.key_id || auth.device?.payload.cid || 'session', limit: auth.session ? REQUEST_LIMITS.session : REQUEST_LIMITS.other });
}

/** Charge one read: { cost, balance }. */
async function chargeRead(env, auth, extra) {
  const { charged, balance_microdollars: balance } = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'read', amount: price('read'), aggregate: true, ...extra });
  return { cost: charged, balance };
}

/**
 * Quote only (`?dry_run=1`): nothing is validated, reserved or charged. Reading the balance is a
 * read, and costs what a read costs this caller (free from the dashboard).
 */
async function quoteOnly(route, request, env, auth) {
  const quote = await dryRunPrice(route, request, auth, env);
  const data = { dry_run: true, op: quote.op, operation: quote.op, price_microdollars: quote.price };
  if (!seesBalance(auth)) return Response.json({ ...data, cost_microdollars: 0 }, { headers: { ...CORS, ...moneyHeaders(0) } });
  const { cost, balance } = paysForReads(auth)
    ? await chargeRead(env, auth)
    : { cost: 0, balance: (await rpc(env.ACCOUNTS, auth.account, 'account')).balance_microdollars };
  return Response.json({ ...data, balance_microdollars: balance, sufficient: balance >= quote.price, cost_microdollars: cost }, { headers: { ...CORS, ...moneyHeaders(cost, balance) } });
}

/** A handler's data as JSON, with what the request cost in all and the balance the caller may see. */
function dataResponse(route, auth, data, read) {
  const { balance_microdollars: reported, ...rest } = data ?? {};
  const total = read.cost + (rest.cost_microdollars ?? 0);
  const balance = seesBalance(auth) ? reported ?? read.balance : undefined;
  return Response.json(
    { ...rest, ...(balance !== undefined ? { balance_microdollars: balance } : {}), cost_microdollars: total },
    { headers: { ...CORS, ...(route.noStore ? { 'Cache-Control': 'no-store' } : {}), ...moneyHeaders(total, balance) } }
  );
}

async function serve(route, request, env, url) {
  refuseSensitiveToAgents(route, request);
  if (route.free) assert(!(await brakeActive(env)), 'cost_brake', 'This free endpoint is paused by the cost-safety brake; paid endpoints keep working', 503);
  const auth = await authorizedCaller(route, request, env);
  requireSettledPrices(route, env);
  await limitCaller(env, auth);
  if (route.billable && url.searchParams.get('dry_run') === '1') return quoteOnly(route, request, env, auth);
  // A billable route charges its own price instead (GET /joined, GET …/budget included).
  const read = meteredRead(request, auth) && !route.billable
    ? await chargeRead(env, auth, route.readBudget === 'circle' ? { circle_read_budget: circleReadBudget(auth, route.params.id) } : {})
    : { cost: 0 };
  const data = await withAgent(request, () => handle(route, request, env, auth));
  if (!(data instanceof Response)) return dataResponse(route, auth, data, read);
  // `cors: 'always'`: the docs runner reads /mcp from its own origin; the handler has refused every other one.
  return route.cors === 'always' ? withCors(data) : data;
}

/** An error's JSON answer, with the headers that tell a client how to authenticate. */
function refusal(error, request, route, env) {
  const response = errorResponse(error);
  const { headers } = response;
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  if (error.status === 401 && request.headers.get('DPoP')) headers.set('WWW-Authenticate', `DPoP error="${error.code || 'invalid_token'}"`);
  if (error.code === 'use_dpop_nonce' && error.details?.dpop_nonce) headers.set('DPoP-Nonce', error.details.dpop_nonce);
  // MCP clients discover how to get a token from this header (MCP authorization, RFC 9728 §5.1).
  else if (error.status === 401 && route?.wwwAuthenticate === 'oauth-resource') headers.set('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(env)}"${request.headers.get('Authorization') ? ', error="invalid_token"' : ''}`);
  return response;
}

const worker = {
  async scheduled(event, env, ctx) {
    identifyCalls(env);
    const daily = new Date(event.scheduledTime ?? Date.now()).getUTCHours() === DAILY_CRON_UTC_HOUR;
    ctx.waitUntil(republishStatusLists(env).then(capacity => daily ? alertStatusCapacity(env, capacity) : false));
    ctx.waitUntil(costMonitorDue(env, daily).then(due => due ? runCostMonitor(env) : null));
  },
  async fetch(request, env) {
    identifyCalls(env);
    const url = new URL(request.url); const path = url.pathname; const { method } = request;
    let route = null;
    try {
      if (method === 'OPTIONS' && answersPreflight(path)) return new Response(null, { status: 204, headers: CORS });
      await admit(request, env, path);
      // The embeddable frame's static files (spec/frame.md §2): only its document may be framed.
      if (path.startsWith('/frame/') && (method === 'GET' || method === 'HEAD') && env.ASSETS) return frameAsset(request, env);
      route = matchRoute(method, path);
      if (!route && env.ASSETS && method === 'GET' && !path.startsWith('/api/')) return env.ASSETS.fetch(request);
      assert(route, 'not_found', 'Not found', 404);
      return await serve(route, request, env, url);
    } catch (error) {
      return refusal(error, request, route, env);
    }
  }
};

/**
 * The resource a route names in its JSON body (`bodyResource`, e.g. an audience's `name`, lower-cased
 * as audience names are), read from a copy so the handler still reads the body: a field's name, or
 * a function of the body and env for one that is not a plain field. Unreadable → none.
 */
async function bodyResource(request, field, env) {
  try {
    const body = await readJson(request.clone(), 65536);
    const value = typeof field === 'function' ? field(body, env) : body[field];
    return typeof value === 'string' ? value.toLowerCase() : undefined;
  } catch { return undefined; }
}

export default worker;
