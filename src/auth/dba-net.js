import { assert } from '../utils/errors.js';
import { resolveAddressLists } from '../services/address-lists.js';
import { resolveNamedLists } from '../services/named-lists.js';
import { evaluateGrants } from '../../packages/verify/src/grants.js';
import { createRttChallenger, rttChallengeNeeded, RTT_NONCE_PREFIX } from '../../packages/verify/src/rtt.js';
import { checkNetClient } from '../../packages/verify/src/net.js';
import { canAccess, SESSION } from './scopes.js';
import { onlineResolver } from '../services/online-dns.js';
import { grantDnsNames } from '../../packages/verify/src/dns.js';

/** Grants that can allow an action on devicebasedauth.org itself (dba:*, or a bare wildcard). */
const dbaGrants = grants => (Array.isArray(grants) ? grants : []).filter(g => Array.isArray(g?.actions) && g.actions.some(a => a === '*' || (typeof a === 'string' && a.startsWith('dba:'))));

/**
 * The named address, area and hours lists and DNS answers a device's dba:* grants need (B10 N8), looked up when
 * the device authenticates so the synchronous scope checks (auth/scopes.js deviceAllows) can use
 * them. Lists come from R2 and DNS over DoH, each through a per-isolate cache. {} when no dba:*
 * grant names either.
 */
export async function resolveDbaNet(env, grants) {
  const named = await resolveNamedLists(env, { grants: dbaGrants(grants).filter(g => g?.where?.lists || g?.when?.lists) });
  const mine = dbaGrants(grants).filter(g => g?.net?.client?.addresses);
  if (!mine.length) return named;
  const names = grantDnsNames(mine);
  const [address_lists, dns] = await Promise.all([resolveAddressLists(env, mine), names.length ? onlineResolver(env).resolveAll(names) : null]);
  return { ...named, ...(Object.keys(address_lists).length ? { address_lists } : {}), ...(dns ? { dns } : {}) };
}

// One challenger per environment; its key is SHA-256 of a label and TOKEN_SIGNING_KEY (a separate
// HMAC key for a separate purpose), so every Worker instance checks the others' nonces.
const challengers = new WeakMap();
function dbaRtt(env) {
  let challenger = challengers.get(env);
  if (!challenger) {
    challenger = crypto.subtle.digest('SHA-256', new TextEncoder().encode(`dba-rtt-nonce:${env.TOKEN_SIGNING_KEY}`)).then(key => createRttChallenger({ secret: new Uint8Array(key) }));
    challengers.set(env, challenger);
  }
  return challenger;
}

/**
 * The round trip a DBA proof measured (B10 N8, done/network_constraints.md §7.1.1): its nonce is
 * an RTT nonce this server issued to this key and address. { rtt_ms, samples, issued_at } or null.
 * issued_at lets the account's object accept it as the D15 replay nonce when it postdates the
 * object's start.
 */
export async function measureDbaRtt(env, payload, proof, peer) {
  if (typeof proof?.nonce !== 'string' || !proof.nonce.startsWith(RTT_NONCE_PREFIX)) return null;
  return (await dbaRtt(env)).check(proof.nonce, { jkt: payload.cnf.jkt, peer });
}

const actionsFor = access => (Array.isArray(access) ? access : [access]).flatMap(a => a === SESSION ? ['dba:session'] : typeof a === 'string' ? [`dba:${a}`, 'dba:session'] : []);

/**
 * canAccess, but a device whose dba:* grant only needs a (better) round-trip measurement gets a
 * timed challenge (401 use_dpop_nonce with an RTT nonce and rtt.samples_left) instead of 403;
 * the CLI and SDK answer it by sending the request again with a proof carrying that nonce.
 */
/** Throw 401 use_dpop_nonce with a fresh RTT nonce for this device (rtt: needed in the body). */
export async function rttChallenge(env, device, needed) {
  const measured = device.rtt ?? null;
  const nonce = await (await dbaRtt(env)).issue({ jkt: device.payload.cnf.jkt, peer: device.location?.network?.ip, samples: measured?.samples ?? 0, best_ms: measured?.rtt_ms });
  assert(false, 'use_dpop_nonce', 'This grant limits the round-trip time: send the request again at once with a new DPoP proof carrying this nonce', 401, { dpop_nonce: nonce, rtt: needed });
}

/**
 * A credential's confirm.net (B10 N8): the confirm request itself must come from an allowed
 * address and, with latency, answer a timed challenge in time. 403 net_not_allowed otherwise.
 */
export async function checkConfirmNet(env, auth) {
  const net = auth.device?.confirmation?.net;
  if (!net?.client) return;
  const names = net.client.addresses?.dns?.names || [];
  const context = { location: auth.device.location, online: true, ...(names.length ? { dns: await onlineResolver(env).resolveAll(names) } : {}) };
  const reasons = [];
  checkNetClient(net.client, context, reasons, {});
  if (!reasons.length) return;
  const needed = rttChallengeNeeded([{ net }], [reasons], auth.device.rtt ?? null);
  if (needed) await rttChallenge(env, auth.device, needed);
  assert(false, 'net_not_allowed', `This credential is confirmed only from the network its confirm.net allows (${reasons.join(', ')})`, 403, { reasons });
}

export async function requireAccess(env, auth, access, resource) {
  if (canAccess(auth, access, resource)) return;
  const device = auth?.device;
  if (device?.dba && env.TOKEN_SIGNING_KEY) {
    const measured = device.rtt ?? null;
    const grants = device.payload.grants;
    for (const action of actionsFor(access)) {
      const result = evaluateGrants(grants, { now: Math.floor(Date.now() / 1000), action, resource, location: device.location, online: true, attestation: device.payload.device?.attestation, ...device.resolved });
      const needed = rttChallengeNeeded(grants, result.reasons, measured);
      if (!needed) continue;
      await rttChallenge(env, device, needed);
    }
  }
  assert(false, 'insufficient_scope', 'Credential does not allow this operation', 403);
}

/**
 * Sign-in latency for a browser session (done/signin_latency.md): no key to bind the nonce to,
 * so it is bound to a random key the consent page chose (`rtt_key`) and, as for devices, to the
 * address. The address binding is what matters: a nonce answered from anywhere else is no
 * measurement, so a helper near devicebasedauth.org cannot answer for a far-away page.
 */
const signInBinding = key => `signin:${typeof key === 'string' ? key : ''}`;
export const RTT_KEY = /^[A-Za-z0-9_-]{16,64}$/;

/** { rtt_ms, samples } for a sign-in nonce sent back from `peer`, or null. */
export async function checkSignInRtt(env, { nonce, key, peer }) {
  const measured = await (await dbaRtt(env)).check(nonce, { jkt: signInBinding(key), peer });
  return measured ? { rtt_ms: measured.rtt_ms, samples: measured.samples } : null;
}

/** A sign-in nonce carrying the samples taken and the best so far. */
export async function issueSignInRtt(env, { key, peer, samples = 0, best_ms }) {
  return (await dbaRtt(env)).issue({ jkt: signInBinding(key), peer, samples, best_ms });
}
