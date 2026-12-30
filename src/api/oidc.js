import { assert, readJson, readText, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { signToken, verifyToken, digest } from '../auth/tokens.js';
import { sha256b64u, signJws, decodeJws, verifyJws } from '../../packages/verify/src/jose.js';
import { activeSigner, issuerName, jwks } from '../services/issuer.js';
import { KEY_SCOPES, EMA_SCOPE, SIGN_IN_SCOPES, asksEmaSetup, refuseScopes } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { mcpResource } from '../auth/mcp-token.js';
import { mcpClient, mcpScopes, namedAudiences, emaClient, emaSetupEndpoint, issueMcpTokens, refreshMcpTokens, clientRedirectAllowed, authenticateTokenClient } from './mcp-oauth.js';
import { SECRET_METHODS } from '../auth/client-secrets.js';
import { findConnectorSite } from '../services/audience-connectors.js';
import { appWebsites, withNamedWebsites } from '../services/app-websites.js';
import { connectorActions, connectorAlso, connectorBudgets, gatewayActions } from '../services/connectors.js';
import { gatewayResource } from '../services/gateway.js';
import { FIRST_PARTY } from '../services/first-party.js';
import { ACR } from '../durable-objects/gates.js';
import { networkLocation } from '../../packages/verify/src/verifier.js';
import { TOKEN_EXCHANGE, assertionsEnabled } from '../auth/assertions.js';
import { exchangeAssertion, exchangeIdJag } from './assertion-exchange.js';
import { JWT_BEARER } from '../auth/id-jag.js';
import { checkSignInRtt, issueSignInRtt, rttChallenge, RTT_KEY } from '../auth/dba-net.js';
import { PERSONAL_SCOPES, agreedClaims, grantedScopes } from './sign-in-claims.js';
import { PROMPTS, confirmedForSite, declinedAnswer, prompts, wantedSignIn } from './oidc-request.js';
import { acceptsGrantor } from '../../packages/verify/src/grantors.js';

export const CODE_SECONDS = 60;
const TOKEN_SECONDS = 600;
export const SCOPES = SIGN_IN_SCOPES;

/**
 * OpenID Connect discovery, also served as OAuth authorization-server metadata (RFC 8414) for MCP
 * clients. Sign-in clients are registered audiences (client_id is the audience name); MCP clients
 * register at /oauth/register and ask for devicebasedauth.org's own API scopes. Their copy (`mcp`)
 * leaves out the scopes about the person: some ask for every scope listed, and no app gets those.
 */
export function oidcConfiguration(env, { mcp = false } = {}) {
  return new Response(JSON.stringify({
    issuer: issuerName(env), authorization_endpoint: `${env.APP_ORIGIN}/oauth/authorize`, token_endpoint: `${env.APP_ORIGIN}/oauth/token`,
    userinfo_endpoint: `${env.APP_ORIGIN}/oauth/userinfo`, jwks_uri: `${env.APP_ORIGIN}/.well-known/jwks.json`, registration_endpoint: `${env.APP_ORIGIN}/oauth/register`,
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token', JWT_BEARER, ...(assertionsEnabled(env) ? [TOKEN_EXCHANGE] : [])],
    subject_types_supported: ['public', 'pairwise'], id_token_signing_alg_values_supported: ['ES256'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', ...SECRET_METHODS], scopes_supported: [...SCOPES.filter(s => !mcp || !PERSONAL_SCOPES.includes(s)), 'offline_access', ...KEY_SCOPES, EMA_SCOPE], authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true, ema_setup_endpoint: emaSetupEndpoint(env),
    claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'auth_time', 'nonce', 'sid', 'amr', 'acr', 'dba_gates', 'dba_net', 'dba_confirmed_at', 'acct', 'dev', 'cid', 'device_name', 'home', 'name', 'name_verified', 'email', 'email_verified', 'email_verified_by', 'github'],
    acr_values_supported: [ACR.gated, ACR.gatedTimeout, ACR.session], claims_parameter_supported: true, prompt_values_supported: PROMPTS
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

/** Send the browser back to the client with these parameters, and who answered (RFC 9207). */
function sendBack(env, redirect, params, more = {}) {
  for (const [name, value] of Object.entries(params)) redirect.searchParams.set(name, value);
  redirect.searchParams.set('iss', issuerName(env));
  return { redirect: redirect.toString(), ...more };
}

const sendCode = async (env, redirect, account, id, now) => sendBack(env, redirect, {
  code: await signToken('dbac_', { account, id, exp: Math.floor(now / 1000) + CODE_SECONDS }, env.TOKEN_SIGNING_KEY)
});

/** Who asks, and where the answer goes: a registered `app` or a site's `audience`, and `redirect`. */
async function askingClient(env, body) {
  const app = await mcpClient(env, body.client_id);
  if (app) assert(typeof body.redirect_uri === 'string' && clientRedirectAllowed(app, body.redirect_uri), 'invalid_redirect_uri', 'redirect_uri is not registered for this client', 400);
  const audience = app ? null : await client(env, body.client_id, body.redirect_uri);
  const redirect = new URL(body.redirect_uri);
  // Registration refuses other schemes; this also covers records stored before it did.
  assert(['https:', 'http:'].includes(redirect.protocol), 'invalid_redirect_uri', 'redirect_uri must use https', 400);
  if (body.state !== undefined) redirect.searchParams.set('state', String(body.state));
  return { app, audience, redirect };
}

const scopeList = scope => String(scope).split(' ').filter(Boolean);

/**
 * Confidential OIDC sign-in (task B17 GO11): an owner-registered confidential client with no
 * MCP resource asking only for OIDC scopes (e.g. Firebase Identity Platform) authenticates with
 * its client_secret at /oauth/token, so PKCE is verified when sent and optional when omitted.
 */
function isConfidentialOidc(app, body) {
  if (!app?.owner || !app.secret_hash || body.resource || app.resource) return false;
  const asked = scopeList(body.scope || '');
  return asked.includes('openid') && asked.every(s => SCOPES.includes(s));
}

function requirePkce({ code_challenge: challenge, code_challenge_method: method }) {
  assert(method === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(challenge || ''), 'invalid_request', 'PKCE with S256 is required');
}

/**
 * GET /oauth/authorize: on to the consent page, with the account the site named as `sub`, so no ID
 * token stays in the page's address. A person agrees to every sign-in to a site, so `prompt=none`
 * always gets interaction_required: the same answer in every browser, which tells a site nothing
 * about who is signed in here. A site that signs devices in has no person to confirm, so
 * `prompt=login` gets login_required there.
 */
export async function oidcAuthorizePage(request, env) {
  const params = new URL(request.url).searchParams;
  const page = () => Response.redirect(`${env.APP_ORIGIN}/authorize.html?${params}`, 302);
  const body = Object.fromEntries(params);
  const asks = prompts(body);
  if (body.claims === undefined && body.id_token_hint === undefined && !asks.includes('none') && !asks.includes('login')) return page();
  let asking;
  // An unknown client or return address is explained on the page; nothing is sent there.
  try { asking = await askingClient(env, body); } catch (error) { if (error instanceof ApiError) return page(); throw error; }
  const { app, audience, redirect } = asking;
  const refuse = (error, error_description) => Response.redirect(sendBack(env, redirect, { error, error_description }).redirect, 302);
  try {
    const device = audience?.sign_in_subject === 'device';
    const { sub, acr_values } = await wantedSignIn(env, body, { device });
    // `prompt` is OpenID Connect's: an app's OAuth request goes to the page, which knows its earlier consent.
    if (asks.includes('none') && (audience || isConfidentialOidc(app, body))) {
      assert(asks.length === 1, 'invalid_request', 'prompt=none cannot be combined with another value');
      return refuse('interaction_required', 'The person agrees to each sign-in at devicebasedauth.org');
    }
    if (device && asks.includes('login')) return refuse('login_required', `${audience.name} signs devices in, and a device cannot confirm who holds it`);
    for (const name of ['claims', 'id_token_hint']) params.delete(name);
    if (sub) params.set('sub', sub);
    if (acr_values) params.set('acr_values', acr_values);
    return page();
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) return refuse('invalid_request', error.message);
    throw error;
  }
}

/** The answer to a site that named an account other than the one signing in. It is not told which that is. */
const wrongAccount = (env, redirect) => sendBack(env, redirect, { error: 'login_required', error_description: 'The account asked for did not sign in' }, { denied: 'account_mismatch' });

/**
 * The signed-in user approves a sign-in for a client (the consent page posts here).
 * Returns the URL to send the browser to.
 */
export async function oidcAuthorize(request, env, auth) {
  const sent = await readJson(request);
  const asking = await askingClient(env, sent);
  try { return await answer({ env, auth, request, sent, ...asking }); } catch (error) {
    // The app or site made this mistake, not the person: it is told (RFC 6749 §4.1.2.1).
    if (!(error instanceof ApiError) || error.code !== 'invalid_scope') throw error;
    return sendBack(env, asking.redirect, { error: error.code, error_description: error.message }, { denied: error.code });
  }
}

/** The person's answer to a request whose client and return address are known. */
async function answer({ env, auth, request, sent, app, audience, redirect }) {
  if (!sent.approve) return sendBack(env, redirect, app && !isConfidentialOidc(app, sent) ? { error: 'access_denied' } : declinedAnswer(sent, auth));
  // Each device is its own user there, so an account cannot sign in (spec/device-sign-in.md).
  assert(audience?.sign_in_subject !== 'device', 'device_sign_in', `${audience?.name} signs devices in, not accounts: a device with a credential for it signs in at POST /api/v1/device-sign-in`, 409);
  const { sub, acr_values } = await wantedSignIn(env, sent);
  if (sub && sub !== auth.account) return wrongAccount(env, redirect);
  const body = { ...sent, acr_values };
  // A site whose owner chose which accounts may hold its credentials (grantable_by) takes sign-ins
  // only from those accounts.
  if (audience && !acceptsGrantor(audience, auth.account)) {
    return sendBack(env, redirect, { error: 'access_denied', error_description: `${audience.name} accepts sign-ins only from accounts its owner chose` }, { denied: 'grantor_not_accepted' });
  }
  assert(body.response_type === 'code', 'unsupported_response_type', 'response_type must be code');
  const confidential = isConfidentialOidc(app, body);
  if (!confidential || body.code_challenge !== undefined || body.code_challenge_method !== undefined) requirePkce(body);
  if (app && !confidential) return mcpAuthorize(env, auth, app, body, redirect);
  const scopes = scopeList(body.scope || 'openid');
  assert(scopes.includes('openid') && scopes.every(s => SCOPES.includes(s)), 'invalid_scope', `scope must include openid and only ${SCOPES.join(', ')}`);
  return signInTo({ env, auth, request, body, redirect, scopes, site: app ? { clientId: app.client_id, owner: app.owner } : { clientId: audience.name, gates: audience.sign_in_gates } });
}

/** The device signing in, as the account's sign-in record and the code name it. */
function signInDevice({ device }) {
  if (!device) return { requester: 'session', device_id: null, device_name: null, amr: ['session'], claims: {} };
  const { sub, cid, device: about } = device.payload;
  return { requester: sub, device_id: sub, device_name: about?.name ?? null, amr: ['dba_device'], claims: { dev: sub, cid, device_name: about?.name } };
}

/**
 * Sign-in latency (done/signin_latency.md): a device's proof carries its own RTT nonce; a browser
 * session sends back the nonce this server gave its page (rtt_key binds it).
 */
async function signInRtt(env, auth, body, bind) {
  if (auth.device) return auth.device.rtt ?? null;
  return body.rtt_nonce ? checkSignInRtt(env, { nonce: String(body.rtt_nonce), ...bind }) : null;
}

/**
 * Sign-in gates (task B7): the account's own, and whatever the site demands, decided in the same
 * account request that stores the code. While they wait the consent page shows the request and
 * asks again; a refusal returns access_denied.
 */
async function signInTo({ env, auth, request, body, redirect, scopes, site }) {
  const id = randomId('code', 12);
  const now = Date.now();
  const share = agreedClaims(body.share, scopes);
  const { amr, claims, ...device } = signInDevice(auth);
  const confirmed = confirmedForSite(body, auth, now);
  const bind = { key: RTT_KEY.test(body.rtt_key ?? '') ? body.rtt_key : '', peer: networkLocation(request)?.ip ?? null };
  const rtt = await signInRtt(env, auth, body, bind);
  const signIn = await rpc(env.ACCOUNTS, auth.account, 'sign-in', {
    account: auth.account, client_id: site.clientId, addr: bind.peer, rtt: rtt ? { rtt_ms: rtt.rtt_ms, samples: rtt.samples } : null, policy: site.gates ?? null, acr_values: String(body.acr_values ?? '').slice(0, 512),
    ...device,
    code: { id, client_id: site.clientId, redirect_uri: body.redirect_uri, ...(body.code_challenge ? { code_challenge: body.code_challenge } : {}), ...(site.owner ? { owner: site.owner } : {}), nonce: body.nonce ? String(body.nonce).slice(0, 256) : undefined, scope: grantedScopes(scopes, share).join(' '), share, auth_time: Math.floor(now / 1000), amr, ...confirmed, ...claims, expires_at: now + CODE_SECONDS * 1000 }
  });
  if (signIn.status === 'pending') return { pending: true, gate_request: signIn.gate_request };
  if (signIn.status === 'rtt_needed') return askForRtt(env, auth, signIn.rtt, rtt, bind);
  if (signIn.status !== 'stored') return sendBack(env, redirect, { error: 'access_denied', error_description: signIn.message }, { denied: signIn.code });
  return sendCode(env, redirect, auth.account, id, now);
}

/** Refuse for now, with the nonce that times the next sample. */
async function askForRtt(env, auth, needed, rtt, bind) {
  if (auth.device) await rttChallenge(env, auth.device, { samples_left: needed.samples_left });
  const nonce = await issueSignInRtt(env, { ...bind, samples: rtt?.samples ?? 0, best_ms: rtt?.rtt_ms });
  return assert(false, 'use_rtt_nonce', 'This sign-in is allowed only within a round-trip time of devicebasedauth.org: send rtt_nonce back at once (POST /api/v1/rtt for another sample, or this request again with rtt_nonce and rtt_key)', 401, { rtt_nonce: nonce, rtt: needed });
}

const noTarget = env => `resource must be ${mcpResource(env)}, ${gatewayResource(env)}, or the MCP URL of a first-party site or a registered audience`;

/**
 * What an app may do where: `scopes` at `site` (null for DBA's own MCP server), and `also`, the
 * other sites one consent covers. `gateway` when it is the gateway to all of them (VX8), whose
 * consent names every site's actions exactly. An action to register apps is left out when the owner
 * named no website for them (`websites`), except from the question whether it was granted before.
 */
async function connectorTarget(env, body, resource) {
  if (resource === mcpResource(env)) return { site: null, scopes: mcpScopes(body.scope), also: [] };
  const asking = body.only_if_granted === true;
  const websites = asking ? [] : appWebsites(body);
  const given = actions => asking ? actions : withNamedWebsites(actions, websites);
  const gateway = resource === gatewayResource(env) ? givenAtSites(gatewayActions(body.scope, env), given) : null;
  // A first-party site's MCP server (a connector record, task B17 VX6), or a registered audience's.
  const site = gateway ? FIRST_PARTY.find(s => s.name === gateway[0].site) : await findConnectorSite(resource, env);
  assert(site, 'invalid_target', noTarget(env));
  if (gateway) return { gateway: true, site, scopes: gateway[0].actions, also: gateway.slice(1), websites };
  // The other sites the owner ticked on the same screen get their read-only defaults (one consent
  // for many audiences); each client still fetches that site's tokens with its own authorization.
  return { site, scopes: given(connectorActions(site, body.scope)), also: connectorAlso(site, body.also, env), websites };
}

/** The gateway's sites with the actions `given` leaves; a site left with none is not connected. */
function givenAtSites(entries, given) {
  const all = new Set(given(entries.flatMap(e => e.actions)));
  return entries.map(e => ({ ...e, actions: e.actions.filter(a => all.has(a)) })).filter(e => e.actions.length);
}

/**
 * Claude's auto-connect setup (AN10): its own client may register the organization's issuer, and
 * nothing is connected. It names the connector its admin set up from, whichever that is, but the
 * trust is the account's. Always the person's own decision, so never answered from an earlier one.
 */
async function setupAuthorize(env, auth, app, body, redirect, resource) {
  if (!emaClient(app, body.redirect_uri)) refuseScopes([EMA_SCOPE], 'This app');
  assert([mcpResource(env), gatewayResource(env)].includes(resource) || await findConnectorSite(resource, env), 'invalid_target', noTarget(env));
  if (body.only_if_granted === true) return { consent_required: true };
  requireRecentSignIn(auth, 'let Claude register your organization');
  const id = randomId('code', 12);
  const now = Date.now();
  await rpc(env.ACCOUNTS, auth.account, 'put-code', { id, code: { kind: 'mcp', setup: true, client_id: app.client_id, client_name: app.client_name, redirect_uri: body.redirect_uri, code_challenge: body.code_challenge, resource, expires_at: now + CODE_SECONDS * 1000 } });
  return sendCode(env, redirect, auth.account, id, now);
}

/**
 * An app asks to use the MCP server as this account. It gets API-key powers, so it needs the same
 * recent sign-in as creating an API key (task S8).
 */
async function mcpAuthorize(env, auth, app, body, redirect) {
  // A client registered for one resource (Power Platform connectors never send `resource`).
  const resource = body.resource ?? app.resource ?? mcpResource(env);
  if (asksEmaSetup(body.scope)) return setupAuthorize(env, auth, app, body, redirect, resource);
  const { site, scopes: asked, also, websites, gateway = false } = await connectorTarget(env, body, resource);
  const { scopes, ...limits } = site ? { scopes: asked } : namedAudiences(asked, body);
  const silent = site && body.only_if_granted === true;
  if (silent) {
    // The consent page asks first whether an earlier consent already covers this request. It
    // grants nothing new, so it needs no recent sign-in; anything wider goes to the screen.
    const found = await rpc(env.ACCOUNTS, auth.account, 'connector-find', { client: await digest(app.client_id), actions: [...scopes, ...(gateway ? also.flatMap(a => a.actions) : [])] });
    if (!found.covers) return { consent_required: true, budgets: found.budgets, ...found.websites };
  } else requireRecentSignIn(auth, 'connect an app to your account');
  const budgets = site && !silent ? connectorBudgets(body.budgets, [site.name, ...also.map(a => a.site)]) : {};
  const id = randomId('code', 12);
  const now = Date.now();
  await rpc(env.ACCOUNTS, auth.account, 'put-code', { id, code: { kind: 'mcp', client_id: app.client_id, client_name: app.client_name, redirect_uri: body.redirect_uri, code_challenge: body.code_challenge, scope: scopes.join(' '), resource, ...limits, ...(auth.device ? { cid: auth.device.payload.cid } : {}), ...(site ? { site: site.name, websites } : {}), ...(also.length ? { also } : {}), ...(Object.keys(budgets).length ? { budgets } : {}), ...(gateway ? { gateway: true } : {}), ...(silent ? { keep: true } : {}), expires_at: now + CODE_SECONDS * 1000 } });
  return sendCode(env, redirect, auth.account, id, now);
}

const TOKEN_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
const tokenJson = body => new Response(JSON.stringify(body), { headers: TOKEN_HEADERS });
const oauthError = (error, description, status = 400) => new Response(JSON.stringify({ error, error_description: description }), { status, headers: TOKEN_HEADERS });

async function refreshGrant(env, params, client) {
  const tokens = await refreshMcpTokens(env, params, client);
  if (tokens?.unavailable) return oauthError('temporarily_unavailable', 'The account\'s devicebasedauth.org balance is empty; the refresh token still works after a deposit', 503);
  return tokens ? tokenJson(tokens) : oauthError('invalid_grant', 'Refresh token is invalid, used or revoked');
}

const assertionGrant = exchange => async (env, params) => {
  const answer = await exchange(env, params);
  return answer.error ? oauthError(answer.error, answer.error_description, answer.status) : tokenJson(answer);
};

/** Does the exchange prove it is the client the code was made for? PKCE, or a confidential client's secret. */
async function provesClient(code, params, client) {
  if (!code.code_challenge) return Boolean(code.owner && client.confidential);
  return typeof params.code_verifier === 'string' && await sha256b64u(params.code_verifier) === code.code_challenge;
}

/** Exchange a code (with PKCE) for tokens. */
async function codeGrant(env, params, client) {
  const codeData = await verifyToken(params.code || '', 'dbac_', env.TOKEN_SIGNING_KEY);
  if (!codeData) return oauthError('invalid_grant', 'Code is invalid or expired');
  let code;
  try { code = await rpc(env.ACCOUNTS, codeData.account, 'take-code', { id: codeData.id, account: codeData.account }); } catch { return oauthError('invalid_grant', 'Code is invalid, used or expired'); }
  if (code.client_id !== params.client_id || code.redirect_uri !== params.redirect_uri) return oauthError('invalid_grant', 'client_id or redirect_uri does not match');
  if (!await provesClient(code, params, client)) return oauthError('invalid_grant', 'PKCE verification failed');
  if (code.kind === 'mcp') {
    if (params.resource !== undefined && params.resource !== code.resource) return oauthError('invalid_target', 'resource does not match the authorization');
    return tokenJson(await issueMcpTokens(env, codeData.account, code, client));
  }
  return await chargeSignIn(env, code) ?? tokenJson(await signInTokens(env, codeData.account, code));
}

/** Bill the sign-in to the client's owner; the error to answer with, or null. */
async function chargeSignIn(env, code) {
  const payer = code.owner ?? (await rpc(env.REGISTRY, 'global', 'get', { name: code.client_id }))?.owner;
  if (!payer) return oauthError('invalid_client', 'Unknown client_id', 401);
  // A sign-in the user's latency rule timed costs the site login_timed (done/signin_latency.md).
  // A device's own sign-in runs a full decision on its grants: login_device.
  const kind = code.subject ? 'login_device' : code.dba_net?.rtt_ms !== undefined ? 'login_timed' : 'login';
  try { await rpc(env.ACCOUNTS, payer, 'charge', { kind, amount: price(kind), aggregate: true, detail: { audience: code.owner ? 'oidc_client' : code.client_id } }); }
  catch (error) { if (error instanceof ApiError && error.status === 402) return oauthError('temporarily_unavailable', 'The site\'s devicebasedauth.org balance is empty', 503); throw error; }
  return null;
}

/** The ID token and access token of a sign-in. */
async function signInTokens(env, account, code) {
  const signer = await activeSigner(env); const now = Math.floor(Date.now() / 1000);
  // `sub` is the account, or the device's own id at a site that signs devices in; `acct` is always
  // the account (there, the one that issued the credential).
  const shared = { iss: issuerName(env), sub: code.subject ?? account, aud: code.client_id, iat: now, exp: now + TOKEN_SECONDS };
  const identity = { acct: account, ...(code.sid ? { sid: code.sid } : {}), ...(code.dev ? { dev: code.dev, cid: code.cid, device_name: code.device_name } : {}), ...(code.home ? { home: code.home } : {}), ...code.shared };
  const { auth_time, amr } = code;
  const optional = Object.fromEntries(['acr', 'dba_gates', 'dba_net', 'dba_confirmed_at', 'nonce'].filter(name => code[name]).map(name => [name, code[name]]));
  const idToken = await signJws({ typ: 'JWT', kid: signer.kid }, { ...shared, auth_time, amr, ...optional, ...identity }, signer.key);
  const accessToken = await signJws({ typ: 'at+jwt', kid: signer.kid }, { ...shared, client_id: code.client_id, scope: code.scope, jti: randomId('at'), ...identity }, signer.key);
  return { access_token: accessToken, token_type: 'Bearer', expires_in: TOKEN_SECONDS, id_token: idToken, scope: code.scope };
}

const TOKEN_GRANTS = new Map([
  ['authorization_code', codeGrant],
  ['refresh_token', refreshGrant],
  [TOKEN_EXCHANGE, assertionGrant(exchangeAssertion)],
  [JWT_BEARER, assertionGrant(exchangeIdJag)]
]);

/** The token endpoint. A sign-in is billed to the client's owner. */
export async function oidcToken(request, env) {
  const type = request.headers.get('Content-Type') || '';
  const params = type.includes('application/json') ? await readJson(request) : Object.fromEntries(new URLSearchParams(await readText(request, 16384)));
  const client = await authenticateTokenClient(request, env, params);
  if (client instanceof Response) return client;
  const grant = TOKEN_GRANTS.get(params.grant_type);
  if (!grant) return oauthError('unsupported_grant_type', 'Only authorization_code, refresh_token, token exchange and jwt-bearer (ID-JAG) are supported');
  return grant(env, params, client);
}

/** A sign-in access token's payload, or null. */
async function signInAccess(env, token) {
  let decoded;
  try {
    const { header } = decodeJws(token);
    const key = jwks(env).keys.find(k => k.kid === header.kid);
    if (header.typ !== 'at+jwt' || !key) return null;
    decoded = await verifyJws(token, key);
  } catch { return null; }
  const payload = decoded?.payload;
  if (!payload || payload.iss !== issuerName(env) || payload.exp < Math.floor(Date.now() / 1000)) return null;
  // Sign-in access tokens only: an MCP app's token (aud /mcp, key_id) is for the MCP server, and a
  // connector token (svc) for one site's.
  return payload.key_id !== undefined || payload.svc !== undefined || payload.aud === mcpResource(env) ? null : payload;
}

const USERINFO_CLAIMS = ['sub', 'acct', 'sid', 'dev', 'cid', 'device_name', 'home', 'name', 'name_verified', 'email', 'email_verified', 'email_verified_by', 'github'];

export async function oidcUserinfo(request, env) {
  const header = request.headers.get('Authorization') || '';
  const payload = await signInAccess(env, header.startsWith('Bearer ') ? header.slice(7) : '');
  if (!payload) return oauthError('invalid_token', 'Access token is invalid or expired', 401);
  const identity = Object.fromEntries(USERINFO_CLAIMS.filter(name => payload[name] !== undefined).map(name => [name, payload[name]]));
  return new Response(JSON.stringify(identity), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
}
