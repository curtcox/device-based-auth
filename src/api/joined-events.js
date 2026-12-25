import { readJson, assert } from '../utils/errors.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { rpc } from '../utils/rpc.js';
import { requireServiceOptIn, JOINED_SITES } from '../services/joined.js';
import { ACCOUNT_ID, EVENTS_AUDIENCE, eventConsent, eventSource, verifyReceipt } from '../services/joined-events.js';
import { allocateStatus, requireFunds } from '../services/credentials.js';
import { price } from '../utils/pricing.js';
import { mayActFor } from '../services/site-delegate.js';

/** subetha must accept keyless event tokens (no synthetic device or rent) before one is issued. */
export function requireEventsService(env) {
  return requireServiceOptIn(env, JOINED_SITES.find(s => s.name === EVENTS_AUDIENCE), AbortSignal.timeout(3000), { service: 'events' });
}

/**
 * Turn site events on, or change them: `consent` is { topic, sources, budget }, already canonical.
 * `change_id`: the approved change this carries out, once however often it is tried.
 */
export async function enableEvents(env, account, consent, change_id) {
  await requireFunds(env, account, price('issue'));
  await requireEventsService(env);
  const status = await allocateStatus(env);
  return rpc(env.ACCOUNTS, account, 'joined-events-enable', { consent, status, change_id });
}

/** Owner consent for site events (task B11 J7): read, enable (paid like an issue), stop. */
export async function joinedEvents(request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'joined-events-get', {});
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'joined-events-disable', {});
  requireRecentSignIn(auth, 'let sites publish events to your subetha topic', 'joined_events_enable');
  return enableEvents(env, auth.account, eventConsent(await readJson(request, 4096)));
}

/**
 * A source site trades its audience-owner key for a 5-minute publish token on one consenting
 * account's topic. Charged to the caller (the site folds it into its own event price).
 */
export async function joinedEventToken(request, env, auth) {
  const body = await readJson(request, 1024);
  assert(typeof body.account === 'string' && ACCOUNT_ID.test(body.account), 'invalid_request', 'account must be a devicebasedauth.org account id');
  const site = eventSource(body.source);
  await requireSourceOwner(env, auth, site);
  const charged = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'event_token', amount: price('event_token'), aggregate: true, detail: { audience: site.name } });
  const token = await rpc(env.ACCOUNTS, body.account, 'joined-events-token', { source: site.name });
  return { ...token, cost_microdollars: charged.charged, balance_microdollars: charged.balance_microdollars };
}

async function requireSourceOwner(env, auth, site) {
  const registered = await rpc(env.REGISTRY, 'global', 'get', { name: site.name });
  assert(registered?.first_party && mayActFor(registered, auth.account), 'forbidden', 'Only the owner of the source site\'s audience, or the account it named, can send its events', 403);
}

/**
 * After publishing a consented account event (balance.*, account.*), the source site shows it to DBA
 * too, so the joined view does not keep serving that site's summary from its 60-second cache. Verified
 * against the site's own keys, deduplicated by event id; charged to the caller at event_receipt.
 */
export async function joinedEventReceipt(request, env, auth) {
  const body = await readJson(request, 6144);
  const now = Date.now();
  // Charged first, refusals included, like event tokens: verification costs DBA either way.
  const charged = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'event_receipt', amount: price('event_receipt'), aggregate: true });
  const receipt = await verifyReceipt(env, body.event, now);
  await requireSourceOwner(env, auth, receipt.site);
  const result = await rpc(env.ACCOUNTS, receipt.account, 'joined-events-receipt', { site: receipt.site.name, type: receipt.type, jti: receipt.jti, iat: receipt.iat });
  return { ...result, cost_microdollars: charged.charged, balance_microdollars: charged.balance_microdollars };
}
