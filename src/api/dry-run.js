import { rpc } from '../utils/rpc.js';
import { enrollmentPrice } from './enrollments.js';
import { price } from '../utils/pricing.js';
import { importMaxPrice } from '../providers/platform/imports.js';

/**
 * The price a dry run quotes. A renewal with new_key_proof rotates (the issue price); a recovery
 * renewal (withdrawn issuer key, no rotation) is free.
 */
export async function dryRunPrice(route, request, auth, env) {
  if (route.handler === 'circles' && new URL(request.url).pathname.endsWith('/changes')) {
    const quote = await rpc(env.ACCOUNTS, auth.account, 'circle-change-quote', { id: route.params.id });
    return { op: 'trust_change', price: quote.price_microdollars };
  }
  if (route.handler === 'enroll-approve') return { op: 'issue', price: await enrollmentPrice(request, env) };
  // An import is priced by its vendor calls and size: quote the most it can cost (imports.js).
  if (route.handler === 'provider-import') return { op: 'provider_import', price: importMaxPrice() };
  if (route.handler !== 'renew') return { op: route.billable, price: price(route.billable) };
  const body = await request.clone().json().catch(() => ({}));
  if (body?.new_key_proof) return { op: 'issue', price: price('issue') };
  return { op: 'renew', price: auth?.device?.recovery ? 0 : price('renew') };
}
