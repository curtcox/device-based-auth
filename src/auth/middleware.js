import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { digest, verifyToken } from './tokens.js';
import { verifyCredential, verifyProof, VerificationError, PROOF_MAX_AGE, CLOCK_SKEW } from '../../packages/verify/src/credential.js';
import { networkLocation } from '../../packages/verify/src/verifier.js';
import { jwks, withdrawnJwks, issuerName, appAudience } from '../services/issuer.js';
import { sessionProvider } from '../providers/sign-in/index.js';
import { isMcpAccessToken, authenticateMcpToken } from './mcp-token.js';
import { sameStatusEntry } from '../durable-objects/account-do.js';
import { resolveDbaNet, measureDbaRtt } from './dba-net.js';
import { REQUEST_LIMITS } from '../utils/limits.js';
import { isAccountId } from '../utils/ids.js';

export const API_KEY_PREFIX = 'dbak_';

// Per-caller request limits (REQUEST_LIMITS). The check runs inside the account's authentication
// call, so it costs no Durable Object request of its own.

/**
 * The `DBA-Account` header: the one account a request is for (todo/right_account.md §3). Checked
 * against the account the caller opens before that account is asked or told anything, so a sign-in
 * to another one opens, records and charges nothing. It only refuses: it never picks an account,
 * and the answer is the same whether or not the account named exists.
 */
function requireNamedAccount(request, account) {
  const expected = request.headers.get('DBA-Account');
  if (expected === null) return;
  assert(isAccountId(expected), 'invalid_account', 'DBA-Account must be one account id');
  assert(expected === account, 'account_mismatch', `This request is for account ${expected}, and you are signed in to ${account}`, 409, { expected_account: expected, account });
}

/**
 * A sign-in provider's session, in the account it opens. One that has no account yet is refused
 * and stores nothing, because the person may have meant another sign-in; only the route that
 * `opens` accounts (POST /api/v1/account) makes one, and reads the address the provider verified.
 */
async function authenticateSession(request, env, token, opens) {
  const provider = sessionProvider(env);
  assert(provider, 'invalid_auth', 'Session sign-in is not configured', 401);
  const signedIn = await provider.session(env, token);
  const session_key = `sid:${signedIn.sid}`;
  // A provider user linked to an account made without it names that account (Clerk's
  // `dba_account`); the account must name this user back (op_init checks it), so the claim alone
  // opens nothing.
  const { account, sub } = signedIn;
  requireNamedAccount(request, account);
  const init = await rpc(env.ACCOUNTS, account, 'init', { account, rate: { id: 'session', limit: REQUEST_LIMITS.session }, session: session_key, addr: clientAddress(request), existing: !opens, ...(account !== sub ? { link_sub: sub } : { ask_email: true }) });
  assert(init.account, 'account_not_opened', 'This sign-in has no devicebasedauth.org account. Open one with POST /api/v1/account, or sign in the way your account knows', 409, { account });
  if (init.email_wanted) {
    const email = await provider.email(env, sub);
    if (email !== undefined) await rpc(env.ACCOUNTS, account, 'init', { account, email, existing: true });
  }
  return { account, session: true, kind: provider.id, factor_age_minutes: signedIn.factor_age_minutes, rated: true, opened: init.opened === true, session_key, dashboard: init.dashboard, ...dashboardNet(init, request) };
}

/**
 * Authenticate: LocalDev (local only), a sign-in provider's session tokens (Clerk; optional), API keys (dbak_…), and
 * devicebasedauth.org's own device credentials ("Authorization: DBA" + DPoP) — DBA is its own
 * first relying party. Returns { account, session, scopes?, sites?, key_id?, device? }; `sites` are
 * the only audiences an API key made for some of them may act for. Every kind honours `DBA-Account`.
 */
export async function authenticate(request, env, { anyAudience = false, recovery = false, opens = false } = {}) {
  const header = request.headers.get('Authorization') || '';
  if (header.startsWith('LocalDev ')) {
    // "LocalDev <account>" or "LocalDev <account> <session>": local sessions may name themselves,
    // so the dashboard gate can tell one browser from another in development.
    const [account, sessionName = 'default', extra] = header.slice(9).trim().split(/\s+/);
    assert(env.ENVIRONMENT === 'local', 'invalid_auth', 'Local authentication is disabled', 401);
    assert(/^[a-zA-Z0-9_-]{1,128}$/.test(account) && /^[a-zA-Z0-9_-]{1,64}$/.test(sessionName) && extra === undefined, 'invalid_auth', 'Invalid local user', 401);
    requireNamedAccount(request, account);
    const session_key = `local:${sessionName}`;
    const init = await rpc(env.ACCOUNTS, account, 'init', { account, rate: { id: 'session', limit: REQUEST_LIMITS.session }, session: session_key, addr: clientAddress(request) });
    return { account, session: true, kind: 'local', rated: true, session_key, dashboard: init.dashboard, ...dashboardNet(init, request) };
  }
  // A key sent the way another service wants it would otherwise be refused as something else.
  const misplaced = /^(\S+)\s+dbak_/.exec(header);
  assert(!misplaced || misplaced[1] === 'ApiKey', 'invalid_auth', 'An API key is sent as Authorization: ApiKey dbak_…, not with another scheme', 401, { reason: 'wrong_scheme' });
  if (header.startsWith('DBA ')) return authenticateDevice(request, env, header.slice(4).trim(), { anyAudience, recovery });
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    // An app connected through the MCP OAuth flow: acts like an API key with the approved scopes.
    if (isMcpAccessToken(token)) return authenticateMcpToken(token, env, account => requireNamedAccount(request, account));
    return authenticateSession(request, env, token, opens);
  }
  if (header.startsWith('ApiKey ')) {
    const token = header.slice(7).trim();
    assert(token.startsWith(API_KEY_PREFIX), 'invalid_auth', `Invalid API key: a key starts with ${API_KEY_PREFIX}`, 401, { reason: 'malformed' });
    const payload = await verifyToken(token, API_KEY_PREFIX, env.TOKEN_SIGNING_KEY, 2048);
    // The signature says only whether this server made the string, so it tells nobody which keys exist.
    assert(payload && typeof payload.account === 'string' && typeof payload.id === 'string', 'invalid_auth', `Invalid API key: part of it is missing or was changed in copying (${token.length} characters arrived)`, 401, { reason: 'altered' });
    requireNamedAccount(request, payload.account);
    const key = await rpc(env.ACCOUNTS, payload.account, 'authenticate-key', { id: payload.id, hash: await digest(token), rate: { id: payload.id, limit: REQUEST_LIMITS.other } });
    return { account: payload.account, key_id: payload.id, scopes: key.scopes, ...(key.audiences ? { sites: key.audiences } : {}), session: false, kind: 'key', rated: true };
  }
  assert(false, 'auth_required', 'Authentication required', 401);
}

/**
 * A credential signed by a withdrawn issuer key, checked against that key. Only the renew route
 * accepts it (`recovery`), and renewCredential then requires the account's registry to hold this
 * exact credential, so a credential forged with the leaked key is refused. Elsewhere the device
 * is told to renew (code reissue_required) instead of getting a bare unknown_kid.
 */
async function verifyWithdrawn(credential, env, recovery) {
  const withdrawn = withdrawnJwks(env);
  if (!withdrawn.keys.length) return null;
  try {
    const result = await verifyCredential(credential, { jwks: withdrawn, issuer: issuerName(env), typ: 'device' });
    assert(recovery, 'reissue_required', `This credential was signed by a withdrawn issuer key; renew it at POST /api/v1/credentials/${result.payload.cid}/renew`, 401, { cid: result.payload.cid });
    return result;
  } catch (error) {
    if (error instanceof VerificationError && error.code === 'unknown_kid') return null;
    throw error;
  }
}

/** The credential's payload, and whether a withdrawn issuer key signed it (`recovered`). */
async function openCredential(credential, env, recovery) {
  try {
    const { payload } = await verifyCredential(credential, { jwks: jwks(env), issuer: issuerName(env), typ: 'device' });
    return { payload, recovered: false };
  } catch (error) {
    if (!(error instanceof VerificationError && error.code === 'unknown_kid')) throw error;
    const result = await verifyWithdrawn(credential, env, recovery);
    if (!result) throw error;
    return { payload: result.payload, recovered: true };
  }
}

/** What the account's record says about a device's own session: its confirmation, parent and sign-in. */
const recordedSession = status => ({
  confirmation: { required: !!status.confirm, until: status.confirmed_until ?? 0, ...(status.confirm?.net ? { net: status.confirm.net } : {}) },
  ...(status.parent_cid ? { delegated_by: status.parent_cid } : {}),
  signed_in_at: status.signed_in_at ?? null,
  dpop_nonce: status.dpop_nonce ?? null
});

async function authenticateDevice(request, env, credential, { anyAudience, recovery }) {
  try {
    const { payload, recovered } = await openCredential(credential, env, recovery);
    requireNamedAccount(request, payload.acct);
    const proof = request.headers.get('DPoP');
    assert(proof, 'proof_required', 'A DPoP proof is required with a DBA credential', 401);
    const verifiedProof = await verifyProof(proof, { method: request.method, url: request.url, credential, jkt: payload.cnf.jkt });
    const now = Math.floor(Date.now() / 1000);
    const dba = payload.aud.includes(appAudience(env));
    // A proof answering this server's timed challenge (dba:* latency, B10 N8) measured a round trip.
    const network = networkLocation(request);
    const timed = await measureDbaRtt(env, payload, verifiedProof, network?.ip);
    const status = await rpc(env.ACCOUNTS, payload.acct, 'credential-status', { cid: payload.cid, rate: { id: payload.cid, limit: REQUEST_LIMITS.other }, proof_key: `${verifiedProof.jkt}:${verifiedProof.jti}`, proof_exp: now + PROOF_MAX_AGE + 2 * CLOCK_SKEW, ...(timed ? { proof_nonce_issued_at: timed.issued_at } : {}), proof_iat: verifiedProof.iat, proof_nonce: verifiedProof.nonce, ...(dba ? { session: `cid:${payload.cid}`, addr: network?.ip ?? null } : {}) });
    // The account's object started a moment ago and cannot rule this proof out (credentials.js):
    // make a new proof with this nonce (RFC 9449 §8). The SDK, the CLI and the samples retry once.
    assert(!status.nonce_required, 'use_dpop_nonce', 'Make a new DPoP proof with the nonce in the DPoP-Nonce header (dpop_nonce) and send the request again', 401, { dpop_nonce: status.dpop_nonce });
    assert(!status.replayed, 'replayed_proof', 'DPoP proof was already used; make a new proof for each request', 401);
    // The account's own record is authoritative and instant; a rotated credential has a new entry.
    assert(status.exists && !status.revoked && sameStatusEntry(status.status, payload.status.status_list), 'revoked', 'Credential has been revoked', 401);
    assert(dba || anyAudience, 'wrong_audience', `Credential is not valid for ${appAudience(env)}`, 401);
    // Address lists and DNS names in dba:* grants (B10 N8), for the scope checks that follow.
    const resolved = dba ? await resolveDbaNet(env, payload.grants) : {};
    const location = { network: timed ? { ...network, rtt_ms: timed.rtt_ms } : network, device: verifiedProof.loc };
    const device = { payload, credential, proof: verifiedProof, dba, ...recordedSession(status), ...(recovered ? { recovery: true } : {}), location, resolved, ...(timed ? { rtt: timed } : {}) };
    const session = dba ? { session_key: `cid:${payload.cid}`, dashboard: status.dashboard, ...dashboardNet(status, request) } : {};
    return { account: payload.acct, session: false, kind: 'device', rated: true, ...session, device };
  } catch (error) {
    if (error instanceof VerificationError) assert(false, error.code, error.message, 401);
    throw error;
  }
}

/** The address Cloudflare saw (the dashboard network rule's input), or null. */
export const clientAddress = request => networkLocation(request)?.ip ?? null;

/** The dashboard network rule's verdict for this session (done/dashboard_net_rule.md), with the address it saw. */
const dashboardNet = (reply, request) => reply.dashboard_net ? { dashboard_net: reply.dashboard_net, client_address: clientAddress(request) } : {};

