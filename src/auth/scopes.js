import { assert } from '../utils/errors.js';
import { DBA_SCOPES } from '../services/first-party.js';
import { evaluateGrants } from '../../packages/verify/src/grants.js';

export const PUBLIC = 'public';
export const SESSION = 'session';
/** A route any valid device credential (for any audience) may call: renew, token exchange. */
export const DEVICE = 'device';
/** Any authenticated caller (session, API key or device). */
export const AUTHENTICATED = 'authenticated';
export const USER_SCOPES = Object.freeze(Object.keys(DBA_SCOPES));
/**
 * Enterprise Managed Auth express setup (task B17 VX6, AN10): granted only to Claude's own
 * client at its exact redirect, never to API keys, devices or other apps, and good only for
 * PUT /api/v1/ema/issuer. It is not a USER_SCOPE, so no key or credential can name it.
 */
export const EMA_SCOPE = 'ema_issuer:manage';
export const EMA_SCOPE_TEXT = 'Let Claude register your Claude organization as a trusted sign-in issuer (Enterprise Managed Auth), so Claude can reconnect the AI clients you already connected without asking you each time.';

/** What an API key or connected app may hold: a leaked one must not be able to make or revoke keys. */
export const KEY_SCOPES = Object.freeze(USER_SCOPES.filter(scope => scope !== 'keys:write'));

/** Parse and deduplicate the scopes of an API key; null when any is unknown. */
export function parseScopes(input) {
  if (!Array.isArray(input) || input.length === 0 || input.some(scope => !KEY_SCOPES.includes(scope))) return null;
  return [...new Set(input)];
}

/**
 * Does a device credential's grants allow "dba:<action>" right now? Only a grant that needs no
 * usage counter, step-up approval or other gate counts: this check cannot enforce either, and treating such
 * a grant as unlimited would ignore the limit its owner wrote (issuance refuses them too).
 */
function deviceAllows(auth, action, resource) {
  if (!auth.device?.dba) return false;
  const result = evaluateGrants(auth.device.payload.grants, { now: Math.floor(Date.now() / 1000), action, resource, location: auth.device.location, online: true, attestation: auth.device.payload.device?.attestation, ...auth.device.resolved });
  return result.results.some(r => r.ok && !r.online?.uses && !r.online?.step_up && !r.online?.gates && !r.online?.gate_policy);
}

/** Is this a dashboard sign-in (a browser session, or a device holding dba:session)? */
export function isDashboardSession(auth) {
  return !!auth && (auth.session === true || deviceAllows(auth, 'dba:session'));
}

/**
 * Routes a dashboard session may use while its sign-in gate has not confirmed it (plan §5.2):
 * the gate flow itself, who am I, and revocation (the panic button must always work).
 */
// Circle disclosure controls and announced exits must remain available to an authenticated
// person even when the circle itself holds their dashboard sign-in. Weakening still waits 24h.
export const UNLOCKED_WHILE_GATED = new Set(['circles', 'dashboard-session', 'whoami', 'revoke-credential', 'revoke-device', 'revoke-all', 'revoke-self', 'unconfirm']);

/** Routes a dashboard session from outside its network rule may use: who am I, and the recovery-code escape. */
export const OPEN_OUTSIDE_NETWORK = new Set(['dashboard-session', 'whoami']);

/**
 * A dashboard session passes the dashboard's network rule (done/dashboard_net_rule.md), then its
 * sign-in gate. Outside the rule even revocation is closed: a session from elsewhere is what the
 * rule exists to stop, and a recovery code (POST /api/v1/session/recover) lets the owner in.
 */
export function requireDashboardUnlocked(auth, handler) {
  if (!auth?.dashboard_net && auth?.dashboard !== 'locked') return;
  if (!isDashboardSession(auth)) return;
  assert(auth.dashboard_net !== 'denied' || OPEN_OUTSIDE_NETWORK.has(handler), 'dashboard_net_not_allowed', `Your devicebasedauth.org account allows its dashboard only from the networks you set; this request came from ${auth.client_address ?? 'an unknown address'}. Use a recovery code (POST /api/v1/session/recover) to get in from here.`, 403, { address: auth.client_address ?? null });
  assert(auth.dashboard !== 'locked' || UNLOCKED_WHILE_GATED.has(handler), 'sign_in_gate_required', 'Confirm this sign-in first: your dashboard sign-in gate has not approved it yet (POST /api/v1/session/confirm)', 403);
}

/** Check route access; undeclared access always denies. */
export function canAccess(auth, access, resource) {
  if (access === PUBLIC) return true;
  if (!auth) return false;
  if (Array.isArray(access)) return access.some(scope => canAccess(auth, scope, resource));
  if (access === DEVICE) return !!auth.device;
  if (access === AUTHENTICATED) return true;
  if (access === SESSION) return auth.session === true || deviceAllows(auth, 'dba:session');
  if (access === EMA_SCOPE) return auth.oauth === true && !!auth.scopes?.includes(EMA_SCOPE);
  if (!USER_SCOPES.includes(access)) return false;
  if (auth.kind === 'key' && !KEY_SCOPES.includes(access)) return false;
  return auth.session === true || !!auth.scopes?.includes(access) || deviceAllows(auth, `dba:${access}`, resource) || deviceAllows(auth, 'dba:session');
}

/**
 * True when the caller pays for reads: API keys (and connected apps) and devices not signed in to
 * the dashboard. Reads from the dashboard are free.
 */
export const paysForReads = auth => !!auth && (auth.kind === 'key' || (auth.kind === 'device' && !canAccess({ ...auth, session: false }, SESSION)));

/**
 * A device credential's monthly cap on what `dba:<action>` may spend: the most generous
 * limits.spend_usd_per_month among its grants that allow the action (and resource) now. None for
 * the signed-in owner, an API key, or when a matching grant has no spend limit.
 * @returns {{ cid: string, limit_microdollars: number } | undefined}
 */
export function deviceSpendCap(auth, action, resource) {
  if (!auth?.device?.dba || canAccess({ ...auth, session: false }, SESSION)) return undefined;
  const grants = auth.device.payload.grants;
  const result = evaluateGrants(grants, { action, resource, now: Math.floor(Date.now() / 1000),
    location: auth.device.location, online: true, attestation: auth.device.payload.device?.attestation, ...auth.device.resolved });
  const usable = result.results.flatMap((r, i) => r.ok && !r.online?.uses && !r.online?.step_up && !r.online?.gates && !r.online?.gate_policy ? [grants[i]] : []);
  if (!usable.length || usable.some(g => g.limits?.spend_usd_per_month === undefined)) return undefined;
  return { cid: auth.device.payload.cid, limit_microdollars: Math.round(Math.max(...usable.map(g => g.limits.spend_usd_per_month)) * 1e6) };
}
