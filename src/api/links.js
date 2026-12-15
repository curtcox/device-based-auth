import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { linkAdapter, LINK_ADAPTERS } from '../providers/links/index.js';
import { flagEnabled } from '../providers/registry.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { VendorError } from '../providers/links/http.js';
import { canAccess, SESSION } from '../auth/scopes.js';
import { evaluateGrants } from '../../packages/verify/src/grants.js';

const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const MAX_CAP = 1_000_000_000;

function monthlyCap(value) {
  if (value === undefined || value === null) return null;
  assert(Number.isSafeInteger(value) && value >= 1 && value <= MAX_CAP, 'invalid_cap', `monthly_cap_microdollars must be a whole number from 1 to ${MAX_CAP}, or null`);
  return value;
}

/**
 * Provider links (task B17 VX2): GET lists them (or one, with the issuer, subject, audience and
 * setup snippets to register at the vendor); POST creates one (recent sign-in, trust_change
 * price); POST …/verify runs the exchange, a harmless call and the negative probe; POST …/token
 * hands out a vendor access token for one operation the link allows (link_token price); DELETE
 * stops minting at once; PATCH changes only the monthly DBA fee cap (recent sign-in,
 * trust_change price), without resetting spend or vendor health.
 */
export async function links(route, request, env, auth) {
  const id = route.params.id;
  assert(id === undefined || LINK_ID.test(id), 'not_found', 'Link not found', 404);
  const action = new URL(request.url).pathname.split('/').at(-1);
  if (request.method === 'GET') return id ? rpc(env.ACCOUNTS, auth.account, 'get-link', { id }) : rpc(env.ACCOUNTS, auth.account, 'list-links');
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'delete-link', { id });
  if (request.method === 'PATCH') {
    requireRecentSignIn(auth, 'change a provider link cap');
    const body = await readJson(request, 4096);
    assert(Object.keys(body).length === 1 && Object.hasOwn(body, 'monthly_cap_microdollars'), 'invalid_request', 'Send only monthly_cap_microdollars (null removes the cap)');
    return rpc(env.ACCOUNTS, auth.account, 'update-link-cap', { id, cap: monthlyCap(body.monthly_cap_microdollars), price: price('trust_change') });
  }
  if (id && action === 'verify') return rpc(env.ACCOUNTS, auth.account, 'verify-link', { id });
  if (id && action === 'token') {
    const body = await readJson(request, 4096);
    assert(typeof body.operation === 'string' && /^[a-z_]{1,40}$/.test(body.operation), 'invalid_request', 'operation is required (one the link allows)');
    return rpc(env.ACCOUNTS, auth.account, 'link-token', { id, operation: body.operation, price: price('link_token'), credential_cap: linkGrantCap(auth, id) });
  }
  if (id && action === 'call') return linkCall(env, auth, id, await readJson(request, 8192));
  requireRecentSignIn(auth, 'create a provider link');
  return rpc(env.ACCOUNTS, auth.account, 'create-link', { input: cleanLink(env, await readJson(request, 16 * 1024)), price: price('trust_change') });
}

/**
 * A device credential's monthly cap on this link's DBA fees: the most generous
 * limits.spend_usd_per_month among its complete grants of dba:links:token that match the link id
 * (a server holding a link-scoped credential, such as subetha.us sending FCM pushes, spends no
 * more than its owner approved). None when the caller is the signed-in owner or an API key, or
 * when a matching grant has no spend limit.
 */
export function linkGrantCap(auth, id) {
  if (!auth.device?.dba || canAccess({ ...auth, session: false }, SESSION)) return undefined;
  const grants = auth.device.payload.grants;
  const result = evaluateGrants(grants, { action: 'dba:links:token', resource: id, now: Math.floor(Date.now() / 1000),
    location: auth.device.location, online: true, attestation: auth.device.payload.device?.attestation, ...auth.device.resolved });
  const usable = result.results.flatMap((r, i) => r.ok && !r.online?.uses && !r.online?.step_up && !r.online?.gates && !r.online?.gate_policy ? [grants[i]] : []);
  if (!usable.length || usable.some(g => g.limits?.spend_usd_per_month === undefined)) return undefined;
  return { cid: auth.device.payload.cid, limit_microdollars: Math.round(Math.max(...usable.map(g => g.limits.spend_usd_per_month)) * 1e6) };
}

function cleanLink(env, body) {
  const adapter = linkAdapter(body.provider);
  assert(adapter, 'invalid_link', `provider must be one of ${Object.keys(LINK_ADAPTERS).join(', ')}`);
  assert(!adapter.flag || flagEnabled(env, adapter.flag), 'provider_disabled', `${body.provider} links are not enabled yet (flag ${adapter.flag})`, 503);
  const name = String(body.name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100);
  assert(name, 'invalid_link', 'name is required');
  const kinds = body.kinds ?? [adapter.kinds[0]];
  assert(Array.isArray(kinds) && kinds.length >= 1 && new Set(kinds).size === kinds.length && kinds.every(k => adapter.kinds.includes(k)), 'invalid_link', `kinds must list some of ${adapter.kinds.join(', ')}`);
  const offered = Object.entries(adapter.operations).filter(([, o]) => kinds.includes(o.kind)).map(([name]) => name);
  const operations = body.operations ?? offered;
  assert(Array.isArray(operations) && operations.length >= 1 && new Set(operations).size === operations.length && operations.every(o => offered.includes(o)), 'invalid_link', `operations must list some of ${offered.join(', ')}`);
  const secret = adapter.secret ? adapter.cleanSecret(body.secret) : undefined;
  assert(adapter.secret || body.secret === undefined, 'invalid_link', `${adapter.provider} links use workload identity and take no secret`);
  return { provider: adapter.provider, name, kinds, operations, target: adapter.cleanTarget(body), monthly_cap_microdollars: monthlyCap(body.monthly_cap_microdollars), ...(secret ? { secret } : {}) };
}

/**
 * POST /api/v1/links/:id/call (task B19 C5): devicebasedauth.org makes one call with a secret
 * link (a Twilio SMS or spoken call, ElevenLabs speech), so the owner's vendor secret never leaves
 * it. The input is checked first, then link_call is charged (and counted in the link's monthly fee
 * cap) before the vendor is called; a vendor refusal after the charge is not refunded.
 */
async function linkCall(env, auth, id, body) {
  assert(typeof body.operation === 'string' && /^[a-z_]{1,40}$/.test(body.operation), 'invalid_request', 'operation is required (one the link allows)');
  const link = await rpc(env.ACCOUNTS, auth.account, 'get-link', { id });
  const adapter = linkAdapter(link.provider);
  assert(adapter?.call && adapter.operations[body.operation], 'operation_not_allowed', `${link.provider} links have no operation ${body.operation} to call`, 403);
  const input = adapter.cleanInput(body.operation, body.input && typeof body.input === 'object' ? body.input : {}, link);
  const paid = await rpc(env.ACCOUNTS, auth.account, 'link-token', { id, operation: body.operation, price: price('link_call'), kind: 'link_call', credential_cap: linkGrantCap(auth, id) });
  let answer;
  try { answer = await adapter.call({ access_token: paid.access_token }, { ...link, target: paid.target }, body.operation, input, { fetcher: vendorFetch(env) }); }
  catch (error) {
    if (!(error instanceof VendorError)) throw error;
    assert(false, 'vendor_refused', `${link.provider} refused the call (${error.status || 'unreachable'}): ${error.message}`, 502, { provider: link.provider, vendor_status: error.status, cost_microdollars: paid.cost_microdollars, balance_microdollars: paid.balance_microdollars });
  }
  const cost = { 'X-Cost-Microdollars': String(paid.cost_microdollars), 'X-Balance-Microdollars': String(paid.balance_microdollars) };
  if (answer.body) return new Response(answer.body, { headers: { 'Content-Type': answer.contentType, 'Cache-Control': 'no-store', ...cost } });
  return Response.json({ ...answer.json, provider: link.provider, operation: body.operation, link: id, cost_microdollars: paid.cost_microdollars, balance_microdollars: paid.balance_microdollars }, { headers: cost });
}

