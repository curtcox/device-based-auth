import { assert, isObject, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { requireRecentSignIn, factorAgeMinutes, REVERIFY_MINUTES } from '../auth/reverify.js';
import { verifyClerkSession, clerkAccount } from '../providers/sign-in/clerk.js';
import { validateGrant, grantGates, GATE_LIMITS } from '../../packages/verify/src/grants.js';
import { AUDIENCE_NAME } from '../durable-objects/registry/audiences.js';
import { validateNet } from '../../packages/verify/src/net.js';
import { addressListUri } from '../services/address-lists.js';
import { clientAddress } from '../auth/middleware.js';
import { MINUTE } from '../utils/time.js';

/**
 * Gate entries for sign-in (done/additional_gates.md §3.3): the same shape as require.gates.
 * The owner gate cannot gate a sign-in: the owner is the one signing in.
 */
function cleanSignInEntries(entries, path) {
  if (entries === null) return null;
  const problems = validateGrant({ actions: ['x:y'], require: { gates: entries } }, path).map(p => p.replace(`${path}.require.gates`, path));
  assert(!problems.length, 'invalid_gates', problems.join('; '));
  assert(!entries.some(e => e.timeout_s > GATE_LIMITS.maxTimeout), 'invalid_gates', `${path}: a sign-in gate entry waits at most ${GATE_LIMITS.maxTimeout} s (one day)`);
  assert(!entries.some(e => e.any.includes('owner')), 'invalid_gates', `${path}: the owner gate cannot gate a sign-in (the owner is who signs in); use a device, an authenticator app, a security key or a webhook`);
  return grantGates({ require: { gates: entries } });
}

/**
 * A sign-in network rule (B10 N8, net-followups; done/network_constraints.md §9):
 * `{ client: { addresses: { cidrs?, lists?, dns? } } }`, checked against the address the sign-in
 * comes from. Lists are the account's own (named by their canonical URI) and are read by the
 * account's object; DNS names are resolved at each sign-in. A site rule may also hold `latency`
 * (done/signin_latency.md): the sign-in is timed with RTT nonces, at most SIGN_IN_RTT_SAMPLES
 * samples so the login price covers them. Webhooks and relays are not checked at sign-in, and
 * the dashboard's rule takes addresses only.
 */
export const SIGN_IN_RTT_SAMPLES = 2;

const keys = o => Object.keys(o || {});
const only = (o, allowed) => keys(o).every(k => allowed.includes(k));

/** Does the rule have only the parts a sign-in checks: client addresses, and latency when allowed? */
function isSignInNet(net, latencyAllowed) {
  const { client } = net;
  if (keys(net).join() !== 'client' || !keys(client).length || !only(client, latencyAllowed ? ['addresses', 'latency'] : ['addresses'])) return false;
  return !client.addresses || (keys(client.addresses).length > 0 && only(client.addresses, ['cidrs', 'lists', 'dns']));
}

/** The rule's latency part with its samples filled in: { latency }, or {} without one. */
function cleanSignInLatency(latency, path) {
  if (!latency) return {};
  assert(only(latency, ['max_rtt_ms', 'samples']) && (latency.samples ?? 1) <= SIGN_IN_RTT_SAMPLES, 'invalid_net', `${path}.latency: a sign-in takes max_rtt_ms and samples (1–${SIGN_IN_RTT_SAMPLES})`);
  return { latency: { max_rtt_ms: latency.max_rtt_ms, samples: latency.samples ?? 1 } };
}

/** The rule's addresses, copied member by member so nothing else is saved. */
const copyAddresses = ({ cidrs, lists, dns }) => ({
  ...(cidrs ? { cidrs: [...cidrs] } : {}),
  ...(lists ? { lists: lists.map(l => ({ id: l.id, uri: l.uri })) } : {}),
  ...(dns ? { dns: { names: [...dns.names], ...(dns.dnssec ? { dnssec: true } : {}) } } : {})
});

function cleanSignInNet(net, path, env, { dns: dnsAllowed = true, latency: latencyAllowed = true } = {}) {
  if (net === null) return null;
  const problems = validateNet(net, path);
  assert(!problems.length, 'invalid_net', problems.join('; '));
  assert(isSignInNet(net, latencyAllowed), 'invalid_net',
    `${path}: a sign-in network rule is { client: { addresses: { cidrs, lists, dns }${latencyAllowed ? ', latency: { max_rtt_ms, samples }' : ''} } } (webhooks and relays are not checked at sign-in${latencyAllowed ? '' : '; the dashboard rule takes addresses only'})`);
  const timed = cleanSignInLatency(net.client.latency, path);
  if (!net.client.addresses) return { client: timed };
  const { lists, dns } = net.client.addresses;
  // Resolving names on every dashboard request would be a DNS fetch per request (done/dashboard_net_rule.md §3).
  assert(dnsAllowed || !dns, 'invalid_net', `${path}: DNS names are not supported in the dashboard rule yet; use CIDRs or an address list`);
  for (const l of lists || []) assert(l.uri === addressListUri(env, l.id), 'invalid_net', `${path}: address list ${l.id} must be named with its URI ${addressListUri(env, l.id)}`);
  return { client: { addresses: copyAddresses(net.client.addresses), ...timed } };
}

/** A map of up to 50 site names to rules, each cleaned with clean(rule, its path). */
function cleanSites(sites, { code, path, holds }, clean) {
  assert(isObject(sites) && Object.keys(sites).length <= 50, code, `${path} maps up to 50 site names to ${holds}`);
  return Object.fromEntries(Object.entries(sites).map(([name, rule]) => {
    assert(AUDIENCE_NAME.test(name), code, `${path}: ${name.slice(0, 80)} is not a site name`);
    return [name, clean(rule, `${path}["${name}"]`)];
  }));
}

/** The `net` setting. Each key replaces its own rule; a key left out keeps the rule it names as it is. */
function cleanNetSettings(net, env) {
  assert(isObject(net) && only(net, ['default', 'audiences', 'dashboard']), 'invalid_net', 'net is { default, audiences: { <site>: rule }, dashboard }');
  const settings = {};
  if (net.default !== undefined) settings.default = cleanSignInNet(net.default, 'net.default', env);
  if (net.audiences !== undefined) settings.audiences = cleanSites(net.audiences ?? {}, { code: 'invalid_net', path: 'net.audiences', holds: 'network rules' }, (rule, path) => cleanSignInNet(rule, path, env));
  if (net.dashboard !== undefined) settings.dashboard = cleanSignInNet(net.dashboard, 'net.dashboard', env, { dns: false, latency: false });
  return settings;
}

const SETTINGS = ['default', 'audiences', 'dashboard', 'net', 'confirm_excludes_me'];

/** The settings a PUT names, checked; one left out stays as it is. */
function cleanSignInSettings(body, env) {
  for (const key of Object.keys(body)) assert(SETTINGS.includes(key), 'invalid_gates', `${key} is not a sign-in gate setting (${SETTINGS.join(', ')})`);
  const settings = {};
  if (body.default !== undefined) settings.default = cleanSignInEntries(body.default, 'default');
  if (body.dashboard !== undefined) settings.dashboard = cleanSignInEntries(body.dashboard, 'dashboard');
  if (body.audiences !== undefined) settings.audiences = cleanSites(body.audiences, { code: 'invalid_gates', path: 'audiences', holds: 'gate entries' }, cleanSignInEntries);
  if (body.net !== undefined) settings.net = cleanNetSettings(body.net, env);
  assert(body.confirm_excludes_me === undefined || typeof body.confirm_excludes_me === 'boolean', 'invalid_gates', 'confirm_excludes_me is true or false');
  return settings;
}

/**
 * GET/PUT /api/v1/settings/sign-in-gates: { default, audiences: { <client>: entries }, dashboard }.
 * Changing them needs a recent sign-in and is announced (plan §3.3, §8).
 */
export async function signInGates(route, request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'get-sign-in-gates');
  // A person's own setting: never an API key or an app (they could switch sign-in gates off
  // without anyone signing in), nor a device; and a recent sign-in.
  assert(auth.session === true, 'session_required', 'Sign-in gates are changed from the dashboard by the signed-in owner, not with an API key or a device', 403);
  requireRecentSignIn(auth, 'change your sign-in gates');
  const body = await readJson(request, 16384);
  const settings = cleanSignInSettings(body, env);
  const result = await rpc(env.ACCOUNTS, auth.account, 'put-sign-in-gates', { settings, account: auth.account, addr: auth.client_address ?? clientAddress(request), confirm_excludes_me: body.confirm_excludes_me === true });
  // Loosening waits for the current gates (202, send the same change again after retry_after);
  // a refusal is 403. Anything else is the saved settings.
  if (result.status === 'pending') return Response.json({ ...result, error: 'This change loosens your sign-in gates, so their current gates must approve it first; send it again once they have', code: 'gate_pending' }, { status: 202 });
  assert(result.status !== 'denied', result.code, 'Your current sign-in gates refused this change', 403);
  return result;
}

/**
 * The dashboard's own sign-in gate (done/additional_gates.md §5.2). GET /api/v1/session says
 * whether this session is confirmed; POST …/confirm opens (or reads) its gate request, and may
 * carry this page's own answer ({ entry, gate, totp | webauthn }); POST …/recover uses a
 * recovery code. A recent sign-in does not bypass the gate.
 */
export async function dashboardSession(route, request, env, auth) {
  assert(auth.session_key, 'insufficient_scope', 'Only a dashboard sign-in has a session to confirm', 403);
  const path = new URL(request.url).pathname;
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'dashboard-status', { session: auth.session_key, addr: auth.client_address ?? clientAddress(request) });
  const body = await readJson(request, 32768);
  if (path.endsWith('/recover')) {
    assert(typeof body.code === 'string' && body.code.length <= 40, 'invalid_recovery_code', 'code is required');
    return rpc(env.ACCOUNTS, auth.account, 'dashboard-recover', { session: auth.session_key, code: body.code, addr: auth.client_address ?? clientAddress(request) });
  }
  return rpc(env.ACCOUNTS, auth.account, 'dashboard-confirm', { account: auth.account, session: auth.session_key, device_id: auth.device?.payload.sub ?? null, device_name: auth.device?.payload.device?.name ?? null, answer: factorAnswer(body) });
}

/** A page's own factor answer ({ entry?, gate, totp | webauthn }) from a request body, or null. */
function factorAnswer(body) {
  if (body.gate === undefined) return null;
  assert(typeof body.gate === 'string' && (body.entry === undefined || (Number.isSafeInteger(body.entry) && body.entry >= 0 && body.entry < 3)), 'invalid_answer', 'gate (and optionally entry) name the gate this page answers for');
  const proof = {};
  if (body.totp) proof.totp = { code: String(body.totp.code ?? '').slice(0, 12) };
  if (body.webauthn) proof.webauthn = Object.fromEntries(['credential_id', 'clientDataJSON', 'authenticatorData', 'signature'].map(k => [k, String(body.webauthn[k] ?? '').slice(0, 8192)]));
  return { entry: body.entry, gate: body.gate, proof };
}

/**
 * POST /api/v1/session/reverify: a dashboard device confirms it is the owner through one of the
 * owner's gates (done/clerk_free_accounts.md §3.4), which then counts as a recent sign-in for
 * REVERIFY_MINUTES. Send it again (with this device's own TOTP or security-key answer, or after
 * another device approved, typing the number shown) until it answers `reverified`. Browser
 * sessions sign in again with their sign-in provider instead.
 *
 * With { session_token } no gate is asked: it is the token of a Google or GitHub (Clerk) sign-in
 * made in the last REVERIFY_MINUTES that opens this same account, which is what signing in again
 * in another window proves (^confirm-by-sign-in).
 */
export async function sessionReverify(request, env, auth) {
  assert(auth.kind === 'device' && auth.device?.dba, 'device_only', 'Only a dashboard device re-verifies through gates; a browser session signs in again', 400);
  const body = await readJson(request, 32768);
  const { payload } = auth.device;
  if (body.session_token !== undefined) {
    assert(env.CLERK_SECRET_KEY, 'clerk_unavailable', 'This server has no Google or GitHub sign-in', 503);
    assert(typeof body.session_token === 'string' && body.session_token.length <= 8192, 'invalid_request', 'session_token is the Clerk session token of a sign-in that opens this account');
    const claims = await verifyClerkSession(env, body.session_token);
    assert(clerkAccount(claims) === auth.account, 'other_account_sign_in', 'That Google or GitHub sign-in does not open this account', 403);
    const age = factorAgeMinutes(claims);
    assert(age !== null && age <= REVERIFY_MINUTES, 'reverification_required', `That sign-in is more than ${REVERIFY_MINUTES} minutes old. Sign in with Google or GitHub again`, 403);
    return rpc(env.ACCOUNTS, auth.account, 'session-confirm-sign-in', { account: auth.account, cid: payload.cid, sub: claims.sub, signed_in_at: Date.now() - age * MINUTE });
  }
  return askToConfirm(env, auth, factorAnswer(body));
}

/** Ask the owner's gates to confirm this dashboard device, or read how that stands; `answer`: its own factor. */
export function askToConfirm(env, auth, answer = null) {
  const { payload } = auth.device;
  return rpc(env.ACCOUNTS, auth.account, 'session-reverify', { account: auth.account, cid: payload.cid, device_id: payload.sub, device_name: payload.device?.name ?? null, answer });
}

/** POST /api/v1/settings/recovery-codes: 10 new one-time codes, shown once (recent sign-in). */
export async function recoveryCodes(request, env, auth) {
  requireRecentSignIn(auth, 'make recovery codes');
  // The account id goes on the recovery sheet: recovering onto a new device needs both.
  return { account: auth.account, ...await rpc(env.ACCOUNTS, auth.account, 'recovery-codes', {}) };
}
