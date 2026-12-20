import { assert, readJson, readText, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { signToken, verifyToken, digest } from '../auth/tokens.js';
import { sha256b64u, signJws, decodeJws, verifyJws } from '../../packages/verify/src/jose.js';
import { activeSigner, issuerName, jwks } from '../services/issuer.js';
import { KEY_SCOPES, EMA_SCOPE } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { mcpClient, mcpResource, mcpScopes, emaClient, issueMcpTokens, refreshMcpTokens, clientRedirectAllowed, authenticateTokenClient } from './mcp-oauth.js';
import { SECRET_METHODS } from '../auth/client-secrets.js';
import { findConnectorSite } from '../services/audience-connectors.js';
import { connectorActions, connectorAlso, connectorBudgets, gatewayActions } from '../services/connectors.js';
import { gatewayResource } from '../services/gateway.js';
import { FIRST_PARTY } from '../services/first-party.js';
import { ACR } from '../durable-objects/gates.js';
import { networkLocation } from '../../packages/verify/src/verifier.js';
import { TOKEN_EXCHANGE, assertionsEnabled } from '../auth/assertions.js';
import { exchangeAssertion, exchangeIdJag } from './assertion-exchange.js';
import { JWT_BEARER } from '../auth/id-jag.js';
import { checkSignInRtt, issueSignInRtt, rttChallenge, RTT_KEY } from '../auth/dba-net.js';
import { acceptsGrantor } from '../../packages/verify/src/grantors.js';

export const CODE_SECONDS = 60;
const TOKEN_SECONDS = 600;
export const SCOPES = ['openid', 'profile', 'device'];

/**
 * OpenID Connect discovery, also served as OAuth authorization-server metadata (RFC 8414) for MCP
 * clients. Sign-in clients are registered audiences (client_id is the audience name); MCP clients
 * register at /oauth/register and ask for devicebasedauth.org's own API scopes.
 */
export function oidcConfiguration(env) {
  return new Response(JSON.stringify({
    issuer: issuerName(env), authorization_endpoint: `${env.APP_ORIGIN}/oauth/authorize`, token_endpoint: `${env.APP_ORIGIN}/oauth/token`,
    userinfo_endpoint: `${env.APP_ORIGIN}/oauth/userinfo`, jwks_uri: `${env.APP_ORIGIN}/.well-known/jwks.json`, registration_endpoint: `${env.APP_ORIGIN}/oauth/register`,
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token', JWT_BEARER, ...(assertionsEnabled(env) ? [TOKEN_EXCHANGE] : [])],
    subject_types_supported: ['public', 'pairwise'], id_token_signing_alg_values_supported: ['ES256'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', ...SECRET_METHODS], scopes_supported: [...SCOPES, 'offline_access', ...KEY_SCOPES, EMA_SCOPE], authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true, ema_setup_endpoint: `${env.APP_ORIGIN}/api/v1/ema/issuer`,
    claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'auth_time', 'nonce', 'amr', 'acr', 'dba_gates', 'dba_net', 'acct', 'dev', 'cid', 'device_name', 'home'],
    acr_values_supported: [ACR.gated, ACR.gatedTimeout, ACR.session], claims_parameter_supported: false
  }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
}

/** Local development lets first-party sites (hashbin, cronly) run their callbacks on localhost. */
function localRedirect(env, audience, redirectUri) {
  if (env.ENVIRONMENT !== 'local' || !audience.first_party) return false;
  try { const u = new URL(redirectUri); return u.protocol === 'http:' && u.hostname === 'localhost' && !u.hash; } catch { return false; }
}

/** May a sign-in to this audience return to redirectUri? */
export const redirectAllowed = (env, audience, redirectUri) => !!audience.redirect_uris?.includes(redirectUri) || localRedirect(env, audience, redirectUri);

async function client(env, clientId, redirectUri) {
  const audience = await rpc(env.REGISTRY, 'global', 'get', { name: String(clientId || '') }).catch(() => null);
  assert(audience, 'invalid_client', 'Unknown client_id (register the site as an audience first)', 400);
  assert(redirectAllowed(env, audience, redirectUri), 'invalid_redirect_uri', 'redirect_uri is not registered for this client', 400);
  return audience;
}

/**
 * The signed-in user approves a sign-in for a client (the consent page posts here).
 * Returns the URL to send the browser to.
 */
export async function oidcAuthorize(request, env, auth) {
  const body = await readJson(request);
  const app = await mcpClient(env, body.client_id);
  if (app) assert(typeof body.redirect_uri === 'string' && clientRedirectAllowed(app, body.redirect_uri), 'invalid_redirect_uri', 'redirect_uri is not registered for this client', 400);
  const audience = app ? null : await client(env, body.client_id, body.redirect_uri);
  const redirect = new URL(body.redirect_uri);
  // Registration refuses other schemes; this also covers records stored before it did.
  assert(['https:', 'http:'].includes(redirect.protocol), 'invalid_redirect_uri', 'redirect_uri must use https', 400);
  if (body.state !== undefined) redirect.searchParams.set('state', String(body.state));
  if (!body.approve) { redirect.searchParams.set('error', 'access_denied'); redirect.searchParams.set('iss', issuerName(env)); return { redirect: redirect.toString() }; }
  // Each device is its own user there, so an account cannot sign in (spec/device-sign-in.md).
  assert(audience?.sign_in_subject !== 'device', 'device_sign_in', `${audience?.name} signs devices in, not accounts: a device with a credential for it signs in at POST /api/v1/device-sign-in`, 409);
  // A site whose owner chose which accounts may hold its credentials (grantable_by) takes sign-ins
  // only from those accounts.
  if (audience && !acceptsGrantor(audience, auth.account)) {
    redirect.searchParams.set('error', 'access_denied');
    redirect.searchParams.set('error_description', `${audience.name} accepts sign-ins only from accounts its owner chose`);
    redirect.searchParams.set('iss', issuerName(env));
    return { redirect: redirect.toString(), denied: 'grantor_not_accepted' };
  }
  assert(body.response_type === 'code', 'unsupported_response_type', 'response_type must be code');
  // Confidential OIDC sign-in (task B17 GO11): an owner-registered confidential client with no
  // MCP resource asking only for OIDC scopes (e.g. Firebase Identity Platform) authenticates with
  // its client_secret at /oauth/token, so PKCE is verified when sent and optional when omitted.
  const askedScopes = String(body.scope || '').split(' ').filter(Boolean);
  const confidentialOidc = Boolean(app?.owner && app?.secret_hash && !body.resource && !app.resource && askedScopes.includes('openid') && askedScopes.every(s => SCOPES.includes(s)));
  if (!confidentialOidc || body.code_challenge !== undefined || body.code_challenge_method !== undefined) {
    assert(body.code_challenge_method === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(body.code_challenge || ''), 'invalid_request', 'PKCE with S256 is required');
  }
  if (app && !confidentialOidc) return mcpAuthorize(env, auth, app, body, redirect);
  const scopes = confidentialOidc ? askedScopes : String(body.scope || 'openid').split(' ').filter(Boolean);
  assert(scopes.includes('openid') && scopes.every(s => SCOPES.includes(s)), 'invalid_scope', `scope must include openid and only ${SCOPES.join(', ')}`);
  // Sign-in gates (task B7): the account's own, and whatever the site demands, decided in the
  // same account request that stores the code. While they wait the consent page shows the request
  // and asks again; a refusal returns access_denied.
  const id = randomId('code', 12);
  const now = Date.now();
  const clientId = confidentialOidc ? app.client_id : audience.name;
  const device = auth.device ? { dev: auth.device.payload.sub, cid: auth.device.payload.cid, device_name: auth.device.payload.device?.name } : {};
  // Sign-in latency (done/signin_latency.md): a device's proof carries its own RTT nonce; a
  // browser session sends back the nonce this server gave its page (rtt_key binds it).
  const peer = networkLocation(request)?.ip ?? null;
  const rttKey = RTT_KEY.test(body.rtt_key ?? '') ? body.rtt_key : '';
  const rtt = auth.device ? auth.device.rtt ?? null : body.rtt_nonce ? await checkSignInRtt(env, { nonce: String(body.rtt_nonce), key: rttKey, peer }) : null;
  const signIn = await rpc(env.ACCOUNTS, auth.account, 'sign-in', {
    account: auth.account, client_id: clientId, addr: peer, rtt: rtt ? { rtt_ms: rtt.rtt_ms, samples: rtt.samples } : null, policy: audience?.sign_in_gates ?? null, acr_values: String(body.acr_values ?? '').slice(0, 512),
    requester: auth.device ? auth.device.payload.sub : 'session', device_id: auth.device?.payload.sub ?? null, device_name: auth.device?.payload.device?.name ?? null,
    code: { id, client_id: clientId, redirect_uri: body.redirect_uri, ...(body.code_challenge ? { code_challenge: body.code_challenge } : {}), ...(confidentialOidc ? { owner: app.owner } : {}), nonce: body.nonce ? String(body.nonce).slice(0, 256) : undefined, scope: scopes.join(' '), auth_time: Math.floor(now / 1000), amr: [auth.device ? 'dba_device' : 'session'], ...device, expires_at: now + CODE_SECONDS * 1000 }
  });
  if (signIn.status === 'pending') return { pending: true, gate_request: signIn.gate_request };
  if (signIn.status === 'rtt_needed') {
    if (auth.device) await rttChallenge(env, auth.device, { samples_left: signIn.rtt.samples_left });
    const nonce = await issueSignInRtt(env, { key: rttKey, peer, samples: rtt?.samples ?? 0, best_ms: rtt?.rtt_ms });
    assert(false, 'use_rtt_nonce', 'This sign-in is allowed only within a round-trip time of devicebasedauth.org: send rtt_nonce back at once (POST /api/v1/rtt for another sample, or this request again with rtt_nonce and rtt_key)', 401, { rtt_nonce: nonce, rtt: signIn.rtt });
  }
  if (signIn.status !== 'stored') {
    redirect.searchParams.set('error', 'access_denied');
    redirect.searchParams.set('error_description', signIn.message);
    redirect.searchParams.set('iss', issuerName(env));
    return { redirect: redirect.toString(), denied: signIn.code };
  }
  const code = await signToken('dbac_', { account: auth.account, id, exp: Math.floor(now / 1000) + CODE_SECONDS }, env.TOKEN_SIGNING_KEY);
  redirect.searchParams.set('code', code);
  redirect.searchParams.set('iss', issuerName(env));
  return { redirect: redirect.toString() };
}

/**
 * An app asks to use the MCP server as this account. It gets API-key powers, so it needs the same
 * recent sign-in as creating an API key (task S8).
 */
async function mcpAuthorize(env, auth, app, body, redirect) {
  // A client registered for one resource (Power Platform connectors never send `resource`).
  const resource = body.resource ?? app.resource ?? mcpResource(env);
  // DBA's own MCP server, a first-party site's (a connector record, task B17 VX6), or the
  // gateway to all of them (VX8): one record whose consent names every site's actions exactly.
  const gateway = resource === gatewayResource(env) ? gatewayActions(body.scope, env) : null;
  const site = gateway ? FIRST_PARTY.find(s => s.name === gateway[0].site) : resource === mcpResource(env) ? null : await findConnectorSite(resource, env);
  assert(resource === mcpResource(env) || site, 'invalid_target', `resource must be ${mcpResource(env)}, ${gatewayResource(env)}, or the MCP URL of a first-party site or a registered audience`);
  const scopes = gateway ? gateway[0].actions : site ? connectorActions(site, body.scope) : mcpScopes(body.scope, { ema: emaClient(app, body.redirect_uri) });
  // The other sites the owner ticked on the same screen get their read-only defaults (one consent
  // for many audiences); each client still fetches that site's tokens with its own authorization.
  const also = gateway ? gateway.slice(1) : site ? connectorAlso(site, body.also, env) : [];
  const silent = site && body.only_if_granted === true;
  if (silent) {
    // The consent page asks first whether an earlier consent already covers this request. It
    // grants nothing new, so it needs no recent sign-in; anything wider goes to the screen.
    const found = await rpc(env.ACCOUNTS, auth.account, 'connector-find', { client: await digest(app.client_id), actions: [...scopes, ...(gateway ? also.flatMap(a => a.actions) : [])] });
    if (!found.covers) return { consent_required: true, budgets: found.budgets };
  } else requireRecentSignIn(auth, 'connect an app to your account');
  const budgets = site && !silent ? connectorBudgets(body.budgets, [site.name, ...also.map(a => a.site)]) : {};
  const id = randomId('code', 12);
  const now = Date.now();
  await rpc(env.ACCOUNTS, auth.account, 'put-code', { id, code: { kind: 'mcp', client_id: app.client_id, client_name: app.client_name, redirect_uri: body.redirect_uri, code_challenge: body.code_challenge, scope: scopes.join(' '), resource, ...(site ? { site: site.name } : {}), ...(also.length ? { also } : {}), ...(Object.keys(budgets).length ? { budgets } : {}), ...(gateway ? { gateway: true } : {}), ...(silent ? { keep: true } : {}), expires_at: now + CODE_SECONDS * 1000 } });
  const code = await signToken('dbac_', { account: auth.account, id, exp: Math.floor(now / 1000) + CODE_SECONDS }, env.TOKEN_SIGNING_KEY);
  redirect.searchParams.set('code', code);
  redirect.searchParams.set('iss', issuerName(env));
  return { redirect: redirect.toString() };
}

function oauthError(error, description, status = 400) {
  return new Response(JSON.stringify({ error, error_description: description }), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}

/** Exchange a code (with PKCE) for an ID token and an access token. Billed to the client's owner. */
export async function oidcToken(request, env) {
  const type = request.headers.get('Content-Type') || '';
  const params = type.includes('application/json') ? await readJson(request) : Object.fromEntries(new URLSearchParams(await readText(request, 16384)));
  const client = await authenticateTokenClient(request, env, params);
  if (client instanceof Response) return client;
  if (params.grant_type === 'refresh_token') {
    const tokens = await refreshMcpTokens(env, params, client);
    if (tokens?.unavailable) return oauthError('temporarily_unavailable', 'The account\'s devicebasedauth.org balance is empty; the refresh token still works after a deposit', 503);
    return tokens ? tokenJson(tokens) : oauthError('invalid_grant', 'Refresh token is invalid, used or revoked');
  }
  if (params.grant_type === TOKEN_EXCHANGE || params.grant_type === JWT_BEARER) {
    const answer = await (params.grant_type === JWT_BEARER ? exchangeIdJag : exchangeAssertion)(env, params);
    return answer.error ? oauthError(answer.error, answer.error_description, answer.status) : tokenJson(answer);
  }
  if (params.grant_type !== 'authorization_code') return oauthError('unsupported_grant_type', 'Only authorization_code, refresh_token, token exchange and jwt-bearer (ID-JAG) are supported');
  const codeData = await verifyToken(params.code || '', 'dbac_', env.TOKEN_SIGNING_KEY);
  if (!codeData) return oauthError('invalid_grant', 'Code is invalid or expired');
  let code;
  try { code = await rpc(env.ACCOUNTS, codeData.account, 'take-code', { id: codeData.id }); } catch { return oauthError('invalid_grant', 'Code is invalid, used or expired'); }
  if (code.client_id !== params.client_id || code.redirect_uri !== params.redirect_uri) return oauthError('invalid_grant', 'client_id or redirect_uri does not match');
  if (code.code_challenge) {
    if (typeof params.code_verifier !== 'string' || await sha256b64u(params.code_verifier) !== code.code_challenge) return oauthError('invalid_grant', 'PKCE verification failed');
  } else if (!code.owner || !client.confidential) {
    return oauthError('invalid_grant', 'PKCE verification failed');
  }
  if (code.kind === 'mcp') {
    if (params.resource !== undefined && params.resource !== code.resource) return oauthError('invalid_target', 'resource does not match the authorization');
    return tokenJson(await issueMcpTokens(env, codeData.account, code, client));
  }
  const payer = code.owner ?? (await rpc(env.REGISTRY, 'global', 'get', { name: code.client_id }))?.owner;
  if (!payer) return oauthError('invalid_client', 'Unknown client_id', 401);
  // A sign-in the user's latency rule timed costs the site login_timed (done/signin_latency.md).
  // A device's own sign-in runs a full decision on its grants: login_device.
  const kind = code.subject ? 'login_device' : code.dba_net?.rtt_ms !== undefined ? 'login_timed' : 'login';
  try { await rpc(env.ACCOUNTS, payer, 'charge', { kind, amount: price(kind), aggregate: true, detail: { audience: code.owner ? 'oidc_client' : code.client_id } }); }
  catch (error) { if (error instanceof ApiError && error.status === 402) return oauthError('temporarily_unavailable', 'The site\'s devicebasedauth.org balance is empty', 503); throw error; }
  const signer = await activeSigner(env); const now = Math.floor(Date.now() / 1000);
  // `sub` is the account, or the device's own id at a site that signs devices in; `acct` is always
  // the account (there, the one that issued the credential).
  const sub = code.subject ?? codeData.account;
  const identity = { acct: codeData.account, ...(code.dev ? { dev: code.dev, cid: code.cid, device_name: code.device_name } : {}), ...(code.home ? { home: code.home } : {}) };
  const idToken = await signJws({ typ: 'JWT', kid: signer.kid }, { iss: issuerName(env), sub, aud: code.client_id, iat: now, exp: now + TOKEN_SECONDS, auth_time: code.auth_time, amr: code.amr, ...(code.acr ? { acr: code.acr } : {}), ...(code.dba_gates ? { dba_gates: code.dba_gates } : {}), ...(code.dba_net ? { dba_net: code.dba_net } : {}), ...(code.nonce ? { nonce: code.nonce } : {}), ...identity }, signer.key);
  const accessToken = await signJws({ typ: 'at+jwt', kid: signer.kid }, { iss: issuerName(env), sub, aud: code.client_id, client_id: code.client_id, scope: code.scope, iat: now, exp: now + TOKEN_SECONDS, jti: randomId('at'), ...identity }, signer.key);
  return new Response(JSON.stringify({ access_token: accessToken, token_type: 'Bearer', expires_in: TOKEN_SECONDS, id_token: idToken, scope: code.scope }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}

function tokenJson(body) {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}

export async function oidcUserinfo(request, env) {
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  let decoded = null;
  try { const { header: h } = decodeJws(token); const key = jwks(env).keys.find(k => k.kid === h.kid); if (h.typ === 'at+jwt' && key) decoded = await verifyJws(token, key); } catch { decoded = null; }
  // Sign-in access tokens only: an MCP app's token (aud /mcp, key_id) is for the MCP server, and a
  // connector token (svc) for one site's.
  if (!decoded || decoded.payload.iss !== issuerName(env) || decoded.payload.exp < Math.floor(Date.now() / 1000) || decoded.payload.key_id !== undefined || decoded.payload.svc !== undefined || decoded.payload.aud === mcpResource(env)) return oauthError('invalid_token', 'Access token is invalid or expired', 401);
  const { sub, acct, dev, cid, device_name, home } = decoded.payload;
  return new Response(JSON.stringify({ sub, acct, ...(dev ? { dev, cid, device_name } : {}), ...(home ? { home } : {}) }), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
}
