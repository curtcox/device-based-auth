import { readJson, assert } from '../utils/errors.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { rpc } from '../utils/rpc.js';
import { requireServiceOptIn, JOINED_SITES } from '../services/joined.js';
import { ACCOUNT_ID, EVENTS_AUDIENCE, eventConsent, eventSource } from '../services/joined-events.js';
import { allocateStatus, requireFunds } from '../services/credentials.js';
import { price } from '../utils/pricing.js';

/** Owner consent for site events (STATUS B11 J7): read, enable (paid like an issue), stop. */
export async function joinedEvents(request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'joined-events-get', {});
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'joined-events-disable', {});
  requireRecentSignIn(auth, 'let sites publish events to your subetha topic');
  const { topic, sources, budget } = eventConsent(await readJson(request, 4096));
  await requireFunds(env, auth.account, price('issue'));
  // subetha must accept keyless event tokens (no synthetic device or rent) before one is issued.
  await requireServiceOptIn(env, JOINED_SITES.find(s => s.name === EVENTS_AUDIENCE), AbortSignal.timeout(3000), { service: 'events' });
  const status = await allocateStatus(env);
  return rpc(env.ACCOUNTS, auth.account, 'joined-events-enable', { consent: { topic, sources, budget }, status });
}

/**
 * A source site trades its audience-owner key for a 5-minute publish token on one consenting
 * account's topic. Charged to the caller (the site folds it into its own event price).
 */
export async function joinedEventToken(request, env, auth) {
  const body = await readJson(request, 1024);
  assert(typeof body.account === 'string' && ACCOUNT_ID.test(body.account), 'invalid_request', 'account must be a devicebasedauth.org account id');
  const site = eventSource(body.source);
  const registered = await rpc(env.REGISTRY, 'global', 'get', { name: site.name });
  assert(registered?.first_party && registered.owner === auth.account, 'forbidden', 'Only the owner of the source site\'s audience can ask for its event tokens', 403);
  const charged = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'event_token', amount: price('event_token'), aggregate: true, detail: { audience: site.name } });
  const token = await rpc(env.ACCOUNTS, body.account, 'joined-events-token', { source: site.name });
  return { ...token, cost_microdollars: charged.charged, balance_microdollars: charged.balance_microdollars };
}
