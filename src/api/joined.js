import { readJson } from '../utils/errors.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { rpc } from '../utils/rpc.js';
import { joinedGrants, JOINED_SITES, joinedSites, requireServiceOptIn } from '../services/joined.js';
import { allocateStatus, requireFunds } from '../services/credentials.js';
import { price } from '../utils/pricing.js';

/** Check the sites whose balances to share, and that each takes the read-only service credential; its grants. */
export async function joinedConsent(env, sites) {
  // Validate before the registry lookup so untrusted site names never reach a fetch.
  joinedGrants(sites, Object.fromEntries(joinedSites(env).map(s => [s.name, { ...s, first_party: true, accept_access_tokens: true }])), env);
  const grants = joinedGrants(sites, await rpc(env.REGISTRY, 'global', 'get-many', { names: sites }), env);
  await Promise.all(sites.map(name => requireServiceOptIn(env, JOINED_SITES.find(s => s.name === name), AbortSignal.timeout(3000))));
  return grants;
}

/** Share these sites' balances. `change_id`: the approved change this carries out, once however often it is tried. */
export async function enableJoined(env, account, sites, change_id) {
  const grants = await joinedConsent(env, sites);
  await requireFunds(env, account, price('issue'));
  const status = await allocateStatus(env);
  return rpc(env.ACCOUNTS, account, 'joined-enable', { sites, grants, status, change_id });
}

/** Read the joined view, share balances (the owner's say), stop, or set alert thresholds. */
export async function joined(request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'joined-read', { fresh: new URL(request.url).searchParams.get('fresh') === '1' });
  if (request.method === 'PATCH') { const { thresholds } = await readJson(request, 4096); return rpc(env.ACCOUNTS, auth.account, 'joined-thresholds', { thresholds }); }
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'joined-disable', {});
  requireRecentSignIn(auth, 'share linked balances with devicebasedauth.org', 'joined_enable');
  return enableJoined(env, auth.account, (await readJson(request, 4096)).sites);
}
