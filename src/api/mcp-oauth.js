/**
 * OAuth for the MCP server (master plan §7.4: "remote, OAuth-protected"), following the MCP
 * authorization spec: protected-resource metadata (RFC 9728), dynamic client registration
 * (RFC 7591), authorization code + PKCE with a `resource` indicator (RFC 8707), and rotating
 * refresh tokens with a short reuse grace window (durable-objects/account/refresh-rotation.js).
 *
 * Registration is stateless, like anonymous enrollment starts (§5.1): the client_id is an
 * HMAC-signed record of the client's name and redirect URIs, so a flood of registrations writes
 * nothing. Storage is written once, when the signed-in owner approves: the connection becomes an
 * API key record (kind "oauth") with the approved scopes, listed and revocable with the account's
 * other API keys. Access tokens are short ES256 JWTs naming that record; every use checks it, so
 * revoking the key cuts the app off at once.
 */
import { price } from '../utils/pricing.js';
import { assert, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { AUDIENCE_NAME } from '../durable-objects/registry/audiences.js';
import { signToken, verifyToken, digest, deriveValue } from '../auth/tokens.js';
import { KEY_SCOPES, EMA_SCOPE, EMA_SCOPE_TEXT } from '../auth/scopes.js';
import { DBA_SCOPES } from '../services/first-party.js';
import { signJws, decodeJws, verifyJws } from '../../packages/verify/src/jose.js';
import { activeSigner, issuerName, jwks } from '../services/issuer.js';
import { cimdClient, isCimdClientId } from '../auth/cimd.js';
import { verifyClientAssertion } from '../auth/client-assertion.js';
import { redirectMatches, isLoopback, knownClientByCimd } from '../auth/known-clients.js';
import { allocateStatus } from '../services/credentials.js';
import { SECRET_METHODS, newClientSecret, presentedClientAuth, clientSecretValid } from '../auth/client-secrets.js';
import { findConnectorSite } from '../services/audience-connectors.js';
import { CONNECTOR_TOKEN_SECONDS, UNPAID_TOKEN_SECONDS, unpaidRefreshOk, connectorToken, connectorScope, describeConnectorSite, describeGateway } from '../services/connectors.js';
import { GATEWAY_SLOT, gatewayResource, signGatewayToken } from '../services/gateway.js';
import { HOUR_SECONDS } from '../utils/time.js';

const MCP_CLIENT_PREFIX = 'dbamcp_';
const REFRESH_PREFIX = 'dbar_';
const MCP_ACCESS_SECONDS = HOUR_SECONDS;
/** Does a client accept this redirect (exact, or loopback with any port)? */
export const clientRedirectAllowed = (client, redirectUri) => client.redirect_uris.some(r => redirectMatches(r, redirectUri));
/** Read-only scopes, granted when a client asks for none. */
const MCP_DEFAULT_SCOPES = Object.freeze(['account:read', 'credentials:read', 'transactions:read']);
export const MAX_REDIRECTS = 5;

/** The protected resource: the MCP endpoint's own URL. */
export const mcpResource = env => `${env.APP_ORIGIN}/mcp`;
export const resourceMetadataUrl = env => `${env.APP_ORIGIN}/.well-known/oauth-protected-resource/mcp`;

/** RFC 9728 protected-resource metadata for /mcp. */
export function protectedResourceMetadata(env) {
  return new Response(JSON.stringify({
    resource: mcpResource(env), authorization_servers: [issuerName(env)], scopes_supported: KEY_SCOPES,
    bearer_methods_supported: ['header'], resource_name: 'devicebasedauth.org MCP server', resource_documentation: `${env.APP_ORIGIN}/docs/#agents`
  }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
}

/**
 * Redirect URIs a public client may register: https without a fragment, or http on a loopback
 * address for native apps (RFC 8252 §7.3).
 */
export function cleanRedirectUri(value) {
  let url;
  try { url = new URL(String(value)); } catch { assert(false, 'invalid_redirect_uri', 'Each redirect_uri must be an absolute URL'); }
  assert(!url.hash && !url.username && !url.password, 'invalid_redirect_uri', 'redirect_uris may not carry a fragment or credentials');
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  assert(url.protocol === 'https:' || loopback, 'invalid_redirect_uri', 'redirect_uris must use https, or http on localhost / 127.0.0.1 / [::1]');
  assert(url.href.length <= 512, 'invalid_redirect_uri', 'redirect_uris must be at most 512 characters');
  return url.href;
}

function registrationError(error, description) {
  return new Response(JSON.stringify({ error, error_description: description }), { status: 400, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}

/**
 * POST /oauth/register (RFC 7591). Public clients (PKCE), or confidential ones with a client
 * secret (src/auth/client-secrets.js); nothing is stored either way.
 */
export async function registerClient(request, env) {
  let body;
  try { body = await request.json(); } catch { return registrationError('invalid_client_metadata', 'Body must be JSON'); }
  try {
    assert(Array.isArray(body?.redirect_uris) && body.redirect_uris.length >= 1 && body.redirect_uris.length <= MAX_REDIRECTS, 'invalid_redirect_uri', `redirect_uris must list 1–${MAX_REDIRECTS} URLs`);
    const redirects = [...new Set(body.redirect_uris.map(cleanRedirectUri))];
    const method = body.token_endpoint_auth_method ?? 'none';
    assert(method === 'none' || SECRET_METHODS.includes(method), 'invalid_client_metadata', `token_endpoint_auth_method may be none, ${SECRET_METHODS.join(' or ')} (PKCE is required either way)`);
    const grants = body.grant_types ?? ['authorization_code', 'refresh_token'];
    assert(Array.isArray(grants) && grants.includes('authorization_code') && grants.every(g => ['authorization_code', 'refresh_token'].includes(g)), 'invalid_client_metadata', 'grant_types may be authorization_code and refresh_token');
    assert(body.response_types === undefined || (Array.isArray(body.response_types) && body.response_types.every(t => t === 'code')), 'invalid_client_metadata', 'response_types may only be code');
    const issued = await issueClient(env, { name: body.client_name, redirects, method, grants });
    return new Response(JSON.stringify(issued), { status: 201, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  } catch (error) {
    if (error instanceof ApiError) return registrationError(error.code === 'invalid_redirect_uri' ? 'invalid_redirect_uri' : 'invalid_client_metadata', error.message);
    throw error;
  }
}

/**
 * Sign a new client id (and make its secret, for a confidential method) from checked redirects;
 * the RFC 7591 registration response. Shared by /oauth/register and the dashboard's registered
 * clients (src/api/oauth-clients.js), so both give the same kind of client.
 */
export async function issueClient(env, { name, redirects, method = 'none', grants = ['authorization_code', 'refresh_token'], resource = null, owner = null }) {
  const clean = String(name ?? 'Unnamed app').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) || 'Unnamed app';
  const iat = Math.floor(Date.now() / 1000);
  const secret = method === 'none' ? null : await newClientSecret();
  const clientId = await signToken(MCP_CLIENT_PREFIX, { n: clean, r: redirects, iat, ...(secret ? { m: method, h: secret.hash } : {}), ...(resource ? { res: resource } : {}), ...(owner ? { o: owner } : {}) }, env.TOKEN_SIGNING_KEY);
  return {
    client_id: clientId, client_id_issued_at: iat, client_name: clean, redirect_uris: redirects,
    ...(secret ? { client_secret: secret.secret, client_secret_expires_at: 0 } : {}),
    token_endpoint_auth_method: method, grant_types: grants, response_types: ['code']
  };
}

/**
 * Decode a registered MCP client id, or resolve a Client ID Metadata Document URL (VX6); null
 * when it is neither or does not check out.
 */
export async function mcpClient(env, clientId) {
  if (isCimdClientId(clientId)) return cimdClient(env, clientId);
  if (typeof clientId !== 'string' || !clientId.startsWith(MCP_CLIENT_PREFIX)) return null;
  const data = await verifyToken(clientId, MCP_CLIENT_PREFIX, env.TOKEN_SIGNING_KEY, 8192);
  if (!data || typeof data.n !== 'string' || !Array.isArray(data.r)) return null;
  return { client_id: clientId, client_name: data.n, redirect_uris: data.r, ...(typeof data.h === 'string' ? { auth_method: data.m, secret_hash: data.h } : {}), ...(typeof data.res === 'string' ? { resource: data.res } : {}), ...(typeof data.o === 'string' ? { owner: data.o } : {}) };
}

/**
 * Client authentication at the token endpoint: fills params.client_id from Basic credentials and
 * returns { assertion } when the request may go on (assertion: a private_key_jwt assertion was
 * verified, src/auth/client-assertion.js), or the refusal (401 invalid_client). A registered
 * confidential client must present its secret; for public clients (sign-in audiences, CIMD and
 * public registrations) a presented secret proves nothing and is ignored, PKCE being what binds them.
 */
export async function authenticateTokenClient(request, env, params) {
  // private_key_jwt (CIMD clients with a key set): verified when sent; the caller learns whether
  // it was, to bind or check refresh tokens. The fields never reach the grant handlers.
  if (params.client_assertion !== undefined || params.client_assertion_type !== undefined) {
    const { client_assertion: assertion, client_assertion_type: type } = params;
    delete params.client_assertion; delete params.client_assertion_type;
    if (request.headers.get('Authorization') || params.client_secret !== undefined) return assertionRefusal('Use one client authentication method, not two');
    if (!isCimdClientId(params.client_id)) return assertionRefusal('Only clients with a Client ID Metadata Document may authenticate with private_key_jwt');
    try { await verifyClientAssertion(env, { clientId: params.client_id, type, assertion }); } catch (error) {
      if (error instanceof ApiError && error.code === 'invalid_client') return assertionRefusal(error.message);
      throw error;
    }
    return { assertion: true };
  }
  const presented = presentedClientAuth(request, params);
  const refuse = description => new Response(JSON.stringify({ error: 'invalid_client', error_description: description }), { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...(presented.basic ? { 'WWW-Authenticate': 'Basic realm="oauth"' } : {}) } });
  if (presented.error) return refuse(presented.error);
  params.client_id = presented.client_id;
  const registered = typeof params.client_id === 'string' && params.client_id.startsWith(MCP_CLIENT_PREFIX) ? await mcpClient(env, params.client_id) : null;
  if (!registered?.secret_hash) return { assertion: false, confidential: false };
  return await clientSecretValid(registered, presented) ? { assertion: false, confidential: true } : refuse('Client authentication failed');
}

const assertionRefusal = description => new Response(JSON.stringify({ error: 'invalid_client', error_description: description }), { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });

/** GET /oauth/client?client_id=… — what the consent page shows about an MCP client. Free. */
export async function describeClient(request, env) {
  const query = new URL(request.url).searchParams;
  const client = await mcpClient(env, query.get('client_id'));
  assert(client, 'invalid_client', 'Unknown or invalid client_id', 404);
  // A connector for a first-party site (VX6): the consent page shows that site's actions.
  // A registered client may name its resource (clientResource), for products that never send one.
  const asked = query.get('resource') ?? client.resource ?? null;
  const gateway = asked === gatewayResource(env);
  const site = asked && !gateway ? await findConnectorSite(asked, env) : null;
  // The consent page shows where the code goes, and warns when only this computer can receive it.
  const loopbackOnly = client.redirect_uris.every(r => isLoopback(new URL(r)));
  return { kind: 'mcp', client_name: client.client_name, redirect_uris: client.redirect_uris, redirect_hosts: [...new Set(client.redirect_uris.map(r => new URL(r).host))], loopback_only: loopbackOnly, registration: client.cimd ? 'cimd' : 'dcr', confidential: Boolean(client.secret_hash), oidc_capable: Boolean(client.owner && client.secret_hash && !client.resource), known: client.known ?? null, resource: mcpResource(env), scopes: { ...Object.fromEntries(KEY_SCOPES.map(s => [s, DBA_SCOPES[s]])), ...(client.known?.id === 'claude' && !site && !gateway ? { [EMA_SCOPE]: EMA_SCOPE_TEXT } : {}) }, default_scopes: MCP_DEFAULT_SCOPES, ...(site || gateway ? { resource: asked, connector: gateway ? describeGateway(env) : describeConnectorSite(site, env) } : {}) };
}

/**
 * May this client, sending the code to this redirect, be granted ema_issuer:manage? Only Claude's
 * own client (its known CIMD document) at its exact pinned redirect (AN10).
 */
export function emaClient(client, redirectUri) {
  const known = client?.known?.id === 'claude' ? knownClientByCimd(client.client_id) : null;
  return Boolean(known && known.redirects.includes(redirectUri));
}

/**
 * The scopes an MCP authorization asks for: DBA scopes only; none means read-only defaults.
 * `ema`: the client may also ask for ema_issuer:manage (emaClient; refreshes, which can only
 * narrow what was approved).
 */
export function mcpScopes(scope, { ema = false } = {}) {
  const asked = String(scope ?? '').split(' ').filter(s => s && s !== 'openid' && s !== 'offline_access');
  if (!asked.length) return [...MCP_DEFAULT_SCOPES];
  assert(asked.every(s => KEY_SCOPES.includes(s) || (ema && s === EMA_SCOPE)), 'invalid_scope', `scope may only list ${KEY_SCOPES.join(', ')}`);
  return [...new Set(asked)];
}

const MAX_NAMED_AUDIENCES = 20;
const MAX_LIMIT_USD = 1_000_000;

/**
 * Which audiences an app that asks for audiences:write may change: those the owner named on the
 * consent page (`audiences`), spending at most `audience_limit_usd` a month on them. With none
 * named the app goes without that scope, so no consent reaches every audience of the account.
 * Returns the scopes to grant, and the limits when there are any.
 */
export function namedAudiences(scopes, { audiences = [], audience_limit_usd: limit = null }) {
  if (!scopes.includes('audiences:write')) return { scopes };
  assert(Array.isArray(audiences) && audiences.length <= MAX_NAMED_AUDIENCES && audiences.every(a => typeof a === 'string' && AUDIENCE_NAME.test(a)), 'invalid_audiences', `audiences must list up to ${MAX_NAMED_AUDIENCES} lower-case domain names`);
  if (!audiences.length) {
    const rest = scopes.filter(s => s !== 'audiences:write');
    assert(rest.length, 'audiences_required', 'This app asks only to change sites: name at least one it may change');
    return { scopes: rest };
  }
  assert(limit === null || (Number.isFinite(limit) && limit >= 0 && limit <= MAX_LIMIT_USD), 'invalid_audience_limit', `audience_limit_usd must be dollars from 0 to ${MAX_LIMIT_USD}, or null for no limit`);
  return { scopes, audiences: [...new Set(audiences)], ...(limit === null ? {} : { audience_limit_microdollars: Math.round(limit * 1e6) }) };
}

const clientDigest = clientId => digest(clientId);
/** `k`: the refresh token was issued to a client that proved its key (private_key_jwt). */
const bound = assertion => (assertion ? { k: 1 } : {});

/**
 * The code was redeemed: store the connection as an API key record and return its first tokens.
 * code: { client_id, client_name, scope, resource }.
 */
export async function issueMcpTokens(env, account, code, { assertion = false } = {}) {
  if (code.site) return issueConnectorTokens(env, account, code, assertion);
  const id = randomId('key', 12);
  const refresh = await signToken(REFRESH_PREFIX, { account, id, n: randomId('r', 12), ...bound(assertion) }, env.TOKEN_SIGNING_KEY);
  const scopes = code.scope.split(' ');
  await rpc(env.ACCOUNTS, account, 'create-key', { id, name: `${code.client_name} (MCP)`, scopes, hash: await digest(refresh), oauth: { client: await clientDigest(code.client_id), resource: code.resource, ...(code.audiences ? { audiences: code.audiences, audience_limit_microdollars: code.audience_limit_microdollars } : {}) } });
  return tokenResponse(env, { account, id, scopes, clientId: code.client_id, refresh });
}

/** Refresh under the registered client's policy; reuse of a rotated token revokes the connection. */
export async function refreshMcpTokens(env, params, { assertion = false } = {}) {
  const data = await verifyToken(params.refresh_token || '', REFRESH_PREFIX, env.TOKEN_SIGNING_KEY, 4096);
  // A refresh token bound to the client's key needs a verified assertion with every use.
  if (data?.k && !assertion) return null;
  if (data?.account && data.c && data.s) return refreshConnectorTokens(env, params, data, assertion);
  if (!data?.account || !data.id) return null;
  // The same client policy applies to DBA's own MCP server and to sibling connectors.
  const refresh = stableRefresh(params.client_id) ? params.refresh_token : await signToken(REFRESH_PREFIX, { account: data.account, id: data.id, n: await successorNonce(env, data), ...bound(assertion) }, env.TOKEN_SIGNING_KEY);
  let key;
  try {
    key = await rpc(env.ACCOUNTS, data.account, 'rotate-oauth-key', { id: data.id, hash: await digest(params.refresh_token), client: await clientDigest(params.client_id || ''), new_hash: await digest(refresh), scopes: params.scope ? mcpScopes(params.scope, { ema: true }) : undefined, price: price('token') });
  } catch (error) {
    // An empty balance leaves the refresh token as it was, so the app can try again after a deposit.
    if (error instanceof ApiError && error.status === 402) return { unavailable: true };
    if (error instanceof ApiError && error.status < 500) return null;
    throw error;
  }
  return tokenResponse(env, { account: data.account, id: data.id, scopes: key.scopes, clientId: params.client_id, refresh });
}

async function tokenResponse(env, { account, id, scopes, clientId, refresh }) {
  const signer = await activeSigner(env); const now = Math.floor(Date.now() / 1000);
  const accessToken = await signJws({ typ: 'at+jwt', kid: signer.kid }, { iss: issuerName(env), sub: account, aud: mcpResource(env), client_id: clientId.slice(0, 64), scope: scopes.join(' '), key_id: id, iat: now, exp: now + MCP_ACCESS_SECONDS, jti: randomId('at') }, signer.key);
  return { access_token: accessToken, token_type: 'Bearer', expires_in: MCP_ACCESS_SECONDS, refresh_token: refresh, scope: scopes.join(' ') };
}

/** Is this bearer token one of ours for the MCP resource (an at+jwt)? Cheap header check only. */
export function isMcpAccessToken(token) {
  try { return decodeJws(token).header.typ === 'at+jwt'; } catch { return false; }
}

/**
 * Authenticate an MCP access token: signature, issuer, audience, expiry, then the key record
 * (not revoked). It then acts like an API key with the token's scopes.
 */
export async function authenticateMcpToken(token, env) {
  let verified = null;
  try {
    const { header } = decodeJws(token);
    const key = jwks(env).keys.find(k => k.kid === header.kid);
    if (key) verified = await verifyJws(token, key);
  } catch { verified = null; }
  const p = verified?.payload;
  assert(p && p.iss === issuerName(env) && p.aud === mcpResource(env) && Number.isSafeInteger(p.exp) && p.exp > Math.floor(Date.now() / 1000) && typeof p.sub === 'string' && typeof p.key_id === 'string', 'invalid_token', 'Access token is invalid or expired', 401);
  const key = await rpc(env.ACCOUNTS, p.sub, 'authenticate-oauth-key', { id: p.key_id, rate: { id: p.key_id, limit: 120 } });
  const { scopes: approved, ...limits } = key;
  const scopes = String(p.scope || '').split(' ').filter(s => approved.includes(s));
  return { account: p.sub, key_id: p.key_id, scopes, ...limits, session: false, kind: 'key', oauth: true, rated: true };
}

// ---- Connector records (task B17 VX6, src/services/connectors.js) -----------------------------

/** A stable refresh token (ChatGPT) is kept across refreshes; every other client's rotates. */
const stableRefresh = clientId => knownClientByCimd(clientId)?.refresh === 'stable';

/**
 * The random part of a rotated refresh token's successor, derived from the token being spent
 * rather than drawn fresh: a racing or retried refresh inside the grace window then gets the very
 * same successor (src/durable-objects/account/refresh-rotation.js), so the client's copies agree.
 * Only this server can compute it; the first token of a chain is still random.
 */
async function successorNonce(env, data) {
  const label = `dbar-successor|${data.account}|${data.c ?? ''}|${data.s ?? ''}|${data.id ?? ''}|${data.n}`;
  return `r${(await deriveValue(env.TOKEN_SIGNING_KEY, label)).slice(0, 22)}`;
}

/**
 * A consent for a first-party site's MCP URL was redeemed: create or extend the client's connector
 * record, then sign that site's first token. The refresh token names the record and the site; its
 * random part's digest is what the record checks, so the record id can come back from the account.
 */
async function issueConnectorTokens(env, account, code, assertion = false) {
  const client = await clientDigest(code.client_id);
  const n = randomId('r', 16);
  const slot = code.gateway ? GATEWAY_SLOT : code.site;
  const args = { client, client_id: code.client_id.slice(0, 512), client_name: code.client_name, site: code.site, actions: code.scope.split(' '), also: code.also ?? [], budgets: code.budgets ?? {}, keep: code.keep === true, exact: code.gateway === true, slot, hash: await digest(n), price: price('issue') };
  const found = await rpc(env.ACCOUNTS, account, 'connector-find', { client });
  let result = await rpc(env.ACCOUNTS, account, 'connector-connect', { ...args, status: found.cid ? null : await allocateStatus(env) });
  // The record ended between the two calls: connect again with a status index of its own.
  if (result.need_status) result = await rpc(env.ACCOUNTS, account, 'connector-connect', { ...args, status: await allocateStatus(env) });
  const refresh = await signToken(REFRESH_PREFIX, { account, c: result.record.cid, s: slot, n, ...bound(assertion) }, env.TOKEN_SIGNING_KEY);
  return connectorResponse(env, account, { record: result.record, site: slot, refresh, clientId: code.client_id });
}

async function refreshConnectorTokens(env, params, data, assertion = false) {
  if (params.resource !== undefined && (data.s === GATEWAY_SLOT ? params.resource !== gatewayResource(env) : (await findConnectorSite(params.resource, env))?.name !== data.s)) return null;
  const stable = stableRefresh(params.client_id);
  const n = stable ? data.n : await successorNonce(env, data);
  let result;
  try {
    result = await rpc(env.ACCOUNTS, data.account, 'connector-refresh', { cid: data.c, site: data.s, client: await clientDigest(params.client_id || ''), hash: await digest(String(data.n)), new_hash: await digest(n), price: price('token'), unpaid_ok: unpaidRefreshOk(data.s) });
  } catch (error) {
    if (error instanceof ApiError && error.status === 402) return { unavailable: true };
    if (error instanceof ApiError && error.status < 500) return null;
    throw error;
  }
  // A rotated token is bound once its client has proved its key; a stable one stays as issued.
  const refresh = stable ? params.refresh_token : await signToken(REFRESH_PREFIX, { account: data.account, c: data.c, s: data.s, n, ...bound(assertion || data.k) }, env.TOKEN_SIGNING_KEY);
  return connectorResponse(env, data.account, { record: result.record, site: data.s, refresh, clientId: params.client_id, unpaid: result.unpaid === true });
}

async function connectorResponse(env, account, { record, site, refresh, clientId, unpaid = false }) {
  if (site === GATEWAY_SLOT) {
    // The gateway's own token (VX8); the sites' tokens are minted per call.
    const { token, expires_in } = await signGatewayToken(env, account, record, clientId);
    return { access_token: token, token_type: 'Bearer', expires_in, refresh_token: refresh, scope: record.grants.flatMap(g => g.actions).join(' ') };
  }
  const lifetime = unpaid ? UNPAID_TOKEN_SECONDS : CONNECTOR_TOKEN_SECONDS;
  const token = await connectorToken(env, account, record, site, Date.now(), lifetime, { unpaid });
  const scope = connectorScope(record, site);
  return { access_token: token, token_type: 'Bearer', expires_in: lifetime, refresh_token: refresh, scope };
}
