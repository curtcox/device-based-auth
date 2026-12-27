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
export const EMA_SCOPE_TEXT = 'Let Claude register your Claude organization as a trusted sign-in issuer (Enterprise Managed Auth), so Claude can reconnect the AI clients you already connected without asking you each time. It replaces the issuers you trust now.';

/** The scopes of a sign-in (OpenID Connect): who the person is, never what an app may do. */
export const SIGN_IN_SCOPES = Object.freeze(['openid', 'profile', 'device', 'email', 'github']);

/**
 * What an app asks to do, from its `scope` parameter. Some clients (ChatGPT) add the sign-in scopes our
 * metadata lists to whatever a site asks for; an app gets no sign-in, so those are left out rather
 * than refused (RFC 6749 §3.3), and the token answer names what was granted. One that is also an action of
 * the site (`offered`) stays.
 */
export const actionScopes = (scope, offered = () => false) => String(scope ?? '').split(' ')
  .filter(s => s && s !== 'openid' && s !== 'offline_access' && (!SIGN_IN_SCOPES.includes(s) || offered(s)));

/**
 * Is this Claude's auto-connect setup: `ema_issuer:manage` and nothing else? It is a consent of its own,
 * never part of an app's connection, so beside any other scope it is one that nobody offers.
 */
export const asksEmaSetup = scope => { const asked = actionScopes(scope); return asked.length > 0 && asked.every(s => s === EMA_SCOPE); };

/**
 * Refuse the scopes that `where` does not have, naming only those: the app that asked is told
 * (error_description, in the characters RFC 6749 §4.1.2.1 allows).
 */
export function refuseScopes(unknown, where) {
  const named = [...new Set(unknown)].join(' ').replace(/[^\x20\x21\x23-\x5B\x5D-\x7E]/g, '?').slice(0, 200);
  assert(!unknown.length, 'invalid_scope', `${where} has no such permission: ${named}`);
}

/** What an API key or connected app may hold: a leaked one must not be able to make or revoke keys. */
export const KEY_SCOPES = Object.freeze(USER_SCOPES.filter(scope => scope !== 'keys:write'));

/**
 * What an API key limited to some sites (its `audiences`) may hold: the scopes whose every route
 * names the site it acts for (`bodyResource` in the route table). Any other scope would reach the
 * whole account.
 */
export const SITE_KEY_SCOPES = Object.freeze(['authorize', 'events:issue']);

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
function isDashboardSession(auth) {
  return !!auth && (auth.session === true || deviceAllows(auth, 'dba:session'));
}

/**
 * What a dashboard session may reach before it is fully trusted, declared on each route as
 * `dashboard` (plan §5.2): 'unlocked-while-gated' routes work while the sign-in gate has not
 * confirmed the session (the gate flow, who am I, revocation: the panic button must always work,
 * and circle disclosure controls and announced exits, whose weakening still waits 24h);
 * 'open-outside-network' routes also work from outside the dashboard's network rule (who am I,
 * and the recovery-code escape).
 */
export const DASHBOARD_UNLOCKED = 'unlocked-while-gated';
export const DASHBOARD_OPEN = 'open-outside-network';

/**
 * A dashboard session passes the dashboard's network rule (done/dashboard_net_rule.md), then its
 * sign-in gate. Outside the rule even revocation is closed: a session from elsewhere is what the
 * rule exists to stop, and a recovery code (POST /api/v1/session/recover) lets the owner in.
 */
export function requireDashboardUnlocked(auth, route) {
  if (!auth?.dashboard_net && auth?.dashboard !== 'locked') return;
  if (!isDashboardSession(auth)) return;
  assert(auth.dashboard_net !== 'denied' || route.dashboard === DASHBOARD_OPEN, 'dashboard_net_not_allowed', `Your devicebasedauth.org account allows its dashboard only from the networks you set; this request came from ${auth.client_address ?? 'an unknown address'}. Use a recovery code (POST /api/v1/session/recover) to get in from here.`, 403, { address: auth.client_address ?? null });
  assert(auth.dashboard !== 'locked' || [DASHBOARD_OPEN, DASHBOARD_UNLOCKED].includes(route.dashboard), 'sign_in_gate_required', 'Confirm this sign-in first: your dashboard sign-in gate has not approved it yet (POST /api/v1/session/confirm)', 403);
}

/**
 * Refuse a key limited to some sites (`auth.sites`) on a route any caller may use, unless the route
 * says it takes one (`siteKeys`): such a route names no site to check the key against.
 */
export function requireSiteKeyRoute(auth, route) {
  assert(!auth?.sites || route.access !== AUTHENTICATED || route.siteKeys === true, 'insufficient_scope', 'This API key is limited to its sites and does not allow this operation', 403);
}

/**
 * Does a key's or connected app's scope reach this resource? A key limited to some sites reaches
 * only those, and only with a scope that names one. An app connected over MCP OAuth with
 * audiences:write changes only the audiences its owner named at the consent (`auth.audiences`).
 */
function scopeReaches(auth, access, resource) {
  if (!auth.scopes?.includes(access)) return false;
  if (auth.sites) return SITE_KEY_SCOPES.includes(access) && auth.sites.includes(resource);
  return access !== 'audiences:write' || !auth.audiences || auth.audiences.includes(resource);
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
  return auth.session === true || scopeReaches(auth, access, resource) || deviceAllows(auth, `dba:${access}`, resource) || deviceAllows(auth, 'dba:session');
}

/**
 * True when the caller pays for reads: API keys (and connected apps) and devices not signed in to
 * the dashboard. Reads from the dashboard are free.
 */
export const paysForReads = auth => !!auth && (auth.kind === 'key' || (auth.kind === 'device' && !canAccess({ ...auth, session: false }, SESSION)));

/**
 * The monthly cap on what `dba:<action>` may spend. For an app connected over MCP OAuth, the limit
 * on audience changes its owner set at the consent; for a device credential, the most generous
 * limits.spend_usd_per_month among its grants that allow the action (and resource) now. None for
 * the signed-in owner, an API key, or when a matching grant has no spend limit.
 * @returns {{ cid?: string, key_id?: string, limit_microdollars: number } | undefined}
 */
export function grantSpendCap(auth, action, resource) {
  if (auth?.audiences && action === 'dba:audiences:write') return auth.audience_limit_microdollars === undefined ? undefined : { key_id: auth.key_id, limit_microdollars: auth.audience_limit_microdollars };
  if (!auth?.device?.dba || canAccess({ ...auth, session: false }, SESSION)) return undefined;
  const grants = auth.device.payload.grants;
  const result = evaluateGrants(grants, { action, resource, now: Math.floor(Date.now() / 1000),
    location: auth.device.location, online: true, attestation: auth.device.payload.device?.attestation, ...auth.device.resolved });
  const usable = result.results.flatMap((r, i) => r.ok && !r.online?.uses && !r.online?.step_up && !r.online?.gates && !r.online?.gate_policy ? [grants[i]] : []);
  if (!usable.length || usable.some(g => g.limits?.spend_usd_per_month === undefined)) return undefined;
  return { cid: auth.device.payload.cid, limit_microdollars: Math.round(Math.max(...usable.map(g => g.limits.spend_usd_per_month)) * 1e6) };
}
