import { rpc } from '../utils/rpc.js';
import { enrollmentPrice } from './enrollments.js';
import { price } from '../utils/pricing.js';
import { importMaxPrice } from '../providers/platform/imports.js';
import { readJson } from '../utils/errors.js';
import { ADDRESS_LIST_BODY_LIMIT } from './address-lists.js';
import { listKindOf } from './named-lists.js';
import { NAMED_LIST_LIMITS, NAMED_LIST_KINDS } from '../services/named-lists.js';

/**
 * The price a dry run quotes. A renewal with new_key_proof rotates (the issue price); a recovery
 * renewal (withdrawn issuer key, no rotation) is free.
 */
export async function dryRunPrice(route, request, auth, env) {
  if (route.handler === 'circles' && new URL(request.url).pathname.endsWith('/changes')) {
    const quote = await rpc(env.ACCOUNTS, auth.account, 'circle-change-quote', { id: route.params.id });
    return { op: 'trust_change', price: quote.price_microdollars };
  }
  // A list is priced by its size and, on a replace, by the prepaid days it already has
  // (account/address-lists.js addressListPrice). Unreadable bodies quote the smallest list.
  if (route.handler === 'address-lists') {
    const body = await readJson(request.clone(), ADDRESS_LIST_BODY_LIMIT).catch(() => ({}));
    const count = Array.isArray(body.cidrs) ? body.cidrs.length : 0;
    const quote = await rpc(env.ACCOUNTS, auth.account, 'address-list-quote', { id: route.params.id, count });
    return { op: 'address_list', price: quote.price_microdollars };
  }
  // Named lists are priced by body size (account/named-lists.js namedListPrice).
  if (route.handler === 'named-lists') {
    const kind = listKindOf(route);
    // One device more or less (roles): priced as the role it leaves behind, at most one larger.
    const sent = route.params.device === undefined ? await readJson(request.clone(), NAMED_LIST_LIMITS.bodyBytes).catch(() => ({}))
      : await rpc(env.ACCOUNTS, auth.account, 'get-named-list', { id: route.params.id, kind }).then(role => ({ ...role, members: [...role.members, route.params.device] }));
    const body = Object.fromEntries(NAMED_LIST_KINDS[kind].fields.map(f => [f, sent?.[f] ?? null]));
    const quote = await rpc(env.ACCOUNTS, auth.account, 'named-list-quote', { id: route.params.id, kind, body });
    return { op: 'address_list', price: quote.price_microdollars };
  }
  if (route.handler === 'enroll-approve') return { op: 'issue', price: await enrollmentPrice(request, env) };
  // An import is priced by its vendor calls and size: quote the most it can cost (imports.js).
  if (route.handler === 'provider-import') return { op: 'provider_import', price: importMaxPrice() };
  // The setup file is fetched at the read price, then the registration or change is charged.
  if (route.handler === 'audience-setup') return { op: 'audience', price: price('read') + price('audience') };
  if (route.handler !== 'renew') return { op: route.billable, price: price(route.billable) };
  const body = await request.clone().json().catch(() => ({}));
  if (body?.new_key_proof) return { op: 'issue', price: price('issue') };
  return { op: 'renew', price: auth?.device?.recovery ? 0 : price('renew') };
}
