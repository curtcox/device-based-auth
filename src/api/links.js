import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { linkAdapter, LINK_ADAPTERS } from '../providers/links/index.js';
import { flagEnabled } from '../providers/registry.js';

const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const MAX_CAP = 1_000_000_000;

function monthlyCap(value) {
  if (value === undefined || value === null) return null;
  assert(Number.isSafeInteger(value) && value >= 1 && value <= MAX_CAP, 'invalid_cap', `monthly_cap_microdollars must be a whole number from 1 to ${MAX_CAP}, or null`);
  return value;
}

/**
 * Provider links (STATUS B17 VX2): GET lists them (or one, with the issuer, subject, audience and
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
    return rpc(env.ACCOUNTS, auth.account, 'link-token', { id, operation: body.operation, price: price('link_token') });
  }
  requireRecentSignIn(auth, 'create a provider link');
  return rpc(env.ACCOUNTS, auth.account, 'create-link', { input: cleanLink(env, await readJson(request, 16 * 1024)), price: price('trust_change') });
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
  return { provider: adapter.provider, name, kinds, operations, target: adapter.cleanTarget(body), monthly_cap_microdollars: monthlyCap(body.monthly_cap_microdollars) };
}
