import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { requireRecentSignIn, factorAgeMinutes, REVERIFY_MINUTES } from '../auth/reverify.js';
import { verifyClerkSession, clerkAccount } from '../providers/sign-in/clerk.js';
import { validateGrant, grantGates, GATE_LIMITS } from '../../packages/verify/src/grants.js';
import { AUDIENCE_NAME } from '../durable-objects/registry-do.js';
import { validateNet } from '../../packages/verify/src/net.js';
import { addressListUri } from '../services/address-lists.js';
import { clientAddress } from '../auth/middleware.js';
import { MINUTE } from '../utils/time.js';

/**
 * Gate entries for sign-in (done/additional_gates.md §3.3): the same shape as require.gates.
 * The owner gate cannot gate a sign-in: the owner is the one signing in.
 */
export function cleanSignInEntries(entries, path) {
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
export function cleanSignInNet(net, path, env, { dns: dnsAllowed = true, latency: latencyAllowed = true } = {}) {
  if (net === null) return null;
  const problems = validateNet(net, path);
  assert(!problems.length, 'invalid_net', problems.join('; '));
  const keys = o => Object.keys(o || {});
  const sources = keys(net.client?.addresses);
  const parts = keys(net.client);
  assert(keys(net).join() === 'client' && parts.length && parts.every(k => k === 'addresses' || (latencyAllowed && k === 'latency')) && (!net.client.addresses || (sources.length && sources.every(k => ['cidrs', 'lists', 'dns'].includes(k)))), 'invalid_net',
    `${path}: a sign-in network rule is { client: { addresses: { cidrs, lists, dns }${latencyAllowed ? ', latency: { max_rtt_ms, samples }' : ''} } } (webhooks and relays are not checked at sign-in${latencyAllowed ? '' : '; the dashboard rule takes addresses only'})`);
  const latency = net.client.latency;
  if (latency) assert(keys(latency).every(k => ['max_rtt_ms', 'samples'].includes(k)) && (latency.samples ?? 1) <= SIGN_IN_RTT_SAMPLES, 'invalid_net', `${path}.latency: a sign-in takes max_rtt_ms and samples (1–${SIGN_IN_RTT_SAMPLES})`);
  const timed = latency ? { latency: { max_rtt_ms: latency.max_rtt_ms, samples: latency.samples ?? 1 } } : {};
  if (!net.client.addresses) return { client: timed };
  const { cidrs, lists, dns } = net.client.addresses;
  // Resolving names on every dashboard request would be a DNS fetch per request (done/dashboard_net_rule.md §3).
  assert(dnsAllowed || !dns, 'invalid_net', `${path}: DNS names are not supported in the dashboard rule yet; use CIDRs or an address list`);
  for (const l of lists || []) assert(l.uri === addressListUri(env, l.id), 'invalid_net', `${path}: address list ${l.id} must be named with its URI ${addressListUri(env, l.id)}`);
  return { client: { addresses: { ...(cidrs ? { cidrs: [...cidrs] } : {}), ...(lists ? { lists: lists.map(l => ({ id: l.id, uri: l.uri })) } : {}), ...(dns ? { dns: { names: [...dns.names], ...(dns.dnssec ? { dnssec: true } : {}) } } : {}) }, ...timed } };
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
  for (const key of Object.keys(body)) assert(['default', 'audiences', 'dashboard', 'net', 'confirm_excludes_me'].includes(key), 'invalid_gates', `${key} is not a sign-in gate setting (default, audiences, dashboard, net, confirm_excludes_me)`);
  const settings = {};
  if (body.default !== undefined) settings.default = cleanSignInEntries(body.default, 'default');
  if (body.dashboard !== undefined) settings.dashboard = cleanSignInEntries(body.dashboard, 'dashboard');
  if (body.audiences !== undefined) {
    assert(body.audiences && typeof body.audiences === 'object' && !Array.isArray(body.audiences) && Object.keys(body.audiences).length <= 50, 'invalid_gates', 'audiences maps up to 50 site names to gate entries');
    settings.audiences = {};
    for (const [name, entries] of Object.entries(body.audiences)) {
      assert(AUDIENCE_NAME.test(name), 'invalid_gates', `audiences: ${name.slice(0, 80)} is not a site name`);
      settings.audiences[name] = cleanSignInEntries(entries, `audiences["${name}"]`);
    }
  }
  if (body.net !== undefined) {
    const n = body.net;
    assert(n && typeof n === 'object' && !Array.isArray(n) && Object.keys(n).every(k => ['default', 'audiences', 'dashboard'].includes(k)), 'invalid_net', 'net is { default, audiences: { <site>: rule }, dashboard }');
    const audiences = n.audiences ?? {};
    assert(audiences && typeof audiences === 'object' && !Array.isArray(audiences) && Object.keys(audiences).length <= 50, 'invalid_net', 'net.audiences maps up to 50 site names to network rules');
    // Each key replaces its own rule; a key left out keeps the rule it names as it is.
    settings.net = {
      ...(n.default !== undefined ? { default: cleanSignInNet(n.default, 'net.default', env) } : {}),
      ...(n.audiences !== undefined ? { audiences: {} } : {}),
      ...(n.dashboard !== undefined ? { dashboard: cleanSignInNet(n.dashboard, 'net.dashboard', env, { dns: false, latency: false }) } : {})
    };
    for (const [name, rule] of Object.entries(n.audiences ?? {})) {
      assert(AUDIENCE_NAME.test(name), 'invalid_net', `net.audiences: ${name.slice(0, 80)} is not a site name`);
      settings.net.audiences[name] = cleanSignInNet(rule, `net.audiences["${name}"]`, env);
    }
  }
  assert(body.confirm_excludes_me === undefined || typeof body.confirm_excludes_me === 'boolean', 'invalid_gates', 'confirm_excludes_me is true or false');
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
  return rpc(env.ACCOUNTS, auth.account, 'session-reverify', { account: auth.account, cid: payload.cid, device_id: payload.sub, device_name: payload.device?.name ?? null, answer: factorAnswer(body) });
}

/** POST /api/v1/settings/recovery-codes: 10 new one-time codes, shown once (recent sign-in). */
export async function recoveryCodes(request, env, auth) {
  requireRecentSignIn(auth, 'make recovery codes');
  // The account id goes on the recovery sheet: recovering onto a new device needs both.
  return { account: auth.account, ...await rpc(env.ACCOUNTS, auth.account, 'recovery-codes', {}) };
}
