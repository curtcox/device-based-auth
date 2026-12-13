import { rpc } from '../utils/rpc.js';
import { verifyCredential } from '../../packages/verify/src/credential.js';
import { verifyRoute } from '../../packages/verify/src/route.js';
import { NET_LIMITS } from '../../packages/verify/src/net.js';
import { jwks, issuerName } from './issuer.js';

/** The audience relay credentials name: devicebasedauth.org itself (its dba:* actions). */
export const RELAY_AUDIENCE = 'devicebasedauth.org';

/** Does any grant need relay hops (a route rule, or addresses checked at the route's origin)? */
export const needsRoute = grants => Array.isArray(grants) && grants.some(g => g?.net?.client?.route || g?.net?.client?.addresses?.of === 'origin');

/**
 * Check the hops a relying party passes to /authorize (`route: { hops, credentials }`, the
 * DBA-Route and DBA-Route-Credentials headers it received; spec/relays.md) the way an offline
 * verifier does, with relay revocation read from the account in one call (relays share the
 * device's account). Returns the evaluator's { route } or { route_error }, or {} when no grant
 * needs a route or none was passed.
 */
export async function resolveOnlineRoute(env, payload, { route, proof, peer, audience, now }) {
  if (!needsRoute(payload.grants) || route === undefined || route === null) return {};
  const ok = typeof route === 'object' && Array.isArray(route.hops) && Array.isArray(route.credentials)
    && route.hops.length <= NET_LIMITS.maxHops && route.credentials.length <= NET_LIMITS.maxHops
    && [...route.hops, ...route.credentials].every(s => typeof s === 'string' && s.length <= 16384);
  if (!ok) return { route_error: 'route_malformed' };
  const relays = [];
  const result = await verifyRoute({
    hops: route.hops, credentials: route.credentials, proof, peer, audience, account: payload.acct, now,
    verifyRelay: async jws => { const { payload: relay } = await verifyCredential(jws, { jwks: jwks(env), issuer: issuerName(env), audience: RELAY_AUDIENCE, now }); relays.push(relay); return relay; }
  });
  if (result.route_error) return result;
  const { live } = await rpc(env.ACCOUNTS, payload.acct, 'relay-status', { relays: relays.map(r => ({ cid: r.cid, jti: r.jti })) });
  return live ? result : { route_error: 'relay_revoked' };
}
