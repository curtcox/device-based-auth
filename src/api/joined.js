import { readJson } from '../utils/errors.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { rpc } from '../utils/rpc.js';
import { FIRST_PARTY } from '../services/first-party.js';
import { joinedGrants, JOINED_SITES, requireServiceOptIn } from '../services/joined.js';
import { allocateStatus, requireFunds } from '../services/credentials.js';
import { price } from '../utils/pricing.js';

/** Manage explicit dashboard consent, or read the joined view with its separate scope. */
export async function joined(request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'joined-read', { fresh: new URL(request.url).searchParams.get('fresh') === '1' });
  if (request.method === 'PATCH') { const { thresholds } = await readJson(request, 4096); return rpc(env.ACCOUNTS, auth.account, 'joined-thresholds', { thresholds }); }
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'joined-disable', {});
  requireRecentSignIn(auth, 'share linked balances with devicebasedauth.org');
  const { sites } = await readJson(request, 4096);
  // Validate before the registry lookup so untrusted site names never reach a fetch.
  joinedGrants(sites, Object.fromEntries(FIRST_PARTY.map(s => [s.name, { ...s, first_party: true, accept_access_tokens: true }])));
  const audiences = await rpc(env.REGISTRY, 'global', 'get-many', { names: sites });
  const grants = joinedGrants(sites, audiences);
  await requireFunds(env, auth.account, price('issue'));
  await Promise.all(sites.map(name => requireServiceOptIn(env, JOINED_SITES.find(s => s.name === name), AbortSignal.timeout(3000))));
  const status = await allocateStatus(env);
  return rpc(env.ACCOUNTS, auth.account, 'joined-enable', { sites, grants, status });
}
