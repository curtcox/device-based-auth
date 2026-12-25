/**
 * Local Sign in with ChatGPT plan-usage helper (`dba openai login|status|logout|draft`, STATUS
 * B14 OA11 §14.4, D27): keeps plan tokens strictly on the user's own machine (in the OS secret
 * store by default, never sent to devicebasedauth.org, no pooling).
 *
 * Uses OAuth 2.0 discovery + DCR (or an explicit --client-id) + PKCE S256 against auth.openai.com,
 * and calls the Responses API directly with `store: false` and `stream: true` as OpenAI's plan
 * usage terms require.
 */
import { decodeJws } from '@devicebasedauth/verify';
import { UsageError, ApiError } from './errors.js';
import { openaiOrigin } from './openai-usage.js';

export const OPENAI_AUTH_ORIGIN = 'https://auth.openai.com';
export const OPENAI_PLAN_SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const OPENAI_DEFAULT_MODEL = 'gpt-5-mini';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Validate an OpenAI auth origin (https:// or loopback http:// for local tests). */
export function openaiAuthOrigin(raw = OPENAI_AUTH_ORIGIN) {
  let url;
  try { url = new URL(raw); } catch { throw new UsageError(`Invalid --auth-origin URL: ${raw}`); }
  const isLocal = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  if ((url.protocol !== 'https:' && !isLocal) || url.username || url.password) {
    throw new UsageError('--auth-origin must be https://… (or http:// on localhost/127.0.0.1) with no credentials');
  }
  return url.origin;
}

/** Read OpenID / OAuth authorization server metadata from the OpenAI auth issuer. */
export async function discoverOpenaiAuth(origin = OPENAI_AUTH_ORIGIN, fetch = (...args) => globalThis.fetch(...args)) {
  const base = openaiAuthOrigin(origin);
  for (const path of ['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server']) {
    const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' }, redirect: 'manual' });
    if (!res.ok) continue;
    const meta = await res.json().catch(() => null);
    if (meta?.authorization_endpoint && meta?.token_endpoint) return meta;
  }
  throw new ApiError(`Could not read OAuth discovery metadata from ${base}`, 'discovery_failed', 502);
}

/** Dynamically register a local public client for the CLI (DCR, loopback redirect). */
export async function registerOpenaiCliClient(registrationEndpoint, redirectUri, fetch = (...args) => globalThis.fetch(...args)) {
  const res = await fetch(registrationEndpoint, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'dba CLI (local)',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code']
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || typeof data.client_id !== 'string' || !data.client_id) {
    throw new ApiError(data.error_description || data.error || `Client registration failed (HTTP ${res.status})`, 'dcr_failed', res.status);
  }
  return data.client_id;
}

/** Build the browser authorization URL with PKCE S256 and state. */
export function openaiAuthorizeUrl(authorizationEndpoint, { clientId, redirectUri, challenge, state, scope = OPENAI_PLAN_SCOPES }) {
  const url = new URL(authorizationEndpoint);
  for (const [k, v] of Object.entries({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    scope
  })) url.searchParams.set(k, v);
  return url.href;
}

/** Extract non-sensitive display claims (sub, email) from an OIDC id_token, if returned. */
export function idTokenClaims(idToken) {
  if (typeof idToken !== 'string') return {};
  try {
    const { payload } = decodeJws(idToken);
    return {
      ...(typeof payload.sub === 'string' ? { sub: payload.sub } : {}),
      ...(typeof payload.email === 'string' ? { email: payload.email } : {})
    };
  } catch { return {}; }
}

/** Redeem an authorization code with PKCE code_verifier for local plan tokens. */
export async function exchangeOpenaiCode(tokenEndpoint, { code, clientId, redirectUri, verifier }, fetch = (...args) => globalThis.fetch(...args), now = Date.now()) {
  const res = await fetch(tokenEndpoint, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier
    }).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new ApiError(data.error_description || data.error || `Token exchange failed (HTTP ${res.status})`, 'token_exchange_failed', res.status);
  }
  const expiresIn = Number(data.expires_in) || 3600;
  return {
    ...idTokenClaims(data.id_token),
    client_id: clientId,
    token_endpoint: tokenEndpoint,
    access_token: data.access_token,
    refresh_token: data.refresh_token || null,
    scope: data.scope || '',
    expires_at: Math.floor(now / 1000) + expiresIn
  };
}

/** Refresh a stored local plan token when expired (or within 60 s of expiry). */
export async function refreshOpenaiPlanToken(record, fetch = (...args) => globalThis.fetch(...args), now = Date.now()) {
  const nowS = Math.floor(now / 1000);
  if (record.access_token && record.expires_at && record.expires_at > nowS + 60) {
    return { record, refreshed: false };
  }
  if (!record.refresh_token || !record.token_endpoint || !record.client_id) {
    throw new UsageError('Local ChatGPT plan token expired and has no refresh token. Run `dba openai login` again.');
  }
  const res = await fetch(record.token_endpoint, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: record.refresh_token,
      client_id: record.client_id
    }).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new ApiError(data.error_description || data.error || `Refresh failed (HTTP ${res.status}); run \`dba openai login\` again`, 'refresh_failed', res.status);
  }
  const expiresIn = Number(data.expires_in) || 3600;
  const next = {
    ...record,
    ...idTokenClaims(data.id_token),
    access_token: data.access_token,
    refresh_token: data.refresh_token || record.refresh_token,
    scope: data.scope || record.scope,
    expires_at: nowS + expiresIn
  };
  return { record: next, refreshed: true };
}

/** Account key used in the OS secret store for one CLI profile's local ChatGPT plan tokens. */
export const planSecretAccount = (profileName = 'default') => `openai-plan:${profileName}`;

/**
 * Save local ChatGPT plan tokens: tokens go into the OS secret store by default (never plaintext
 * on disk unless keyStore === 'file' or OS store is unavailable in 'auto' mode). Non-secret
 * metadata is written via `files.writeJson(metaPath, meta)`.
 */
export async function saveOpenaiPlanTokens(record, { secrets, files, metaPath, profileName = 'default', keyStore = 'auto' }) {
  const { access_token, refresh_token, ...meta } = record;
  const secretPayload = JSON.stringify({ access_token, refresh_token: refresh_token || null });
  const account = planSecretAccount(profileName);

  if (keyStore !== 'file' && secrets) {
    const saved = await secrets.save(account, secretPayload);
    if (saved) {
      await files.writeJson(metaPath, { ...meta, token_store: secrets.backend, token_store_account: account });
      return { storage: secrets.backend, account };
    }
    if (keyStore === 'os') {
      throw new UsageError('Could not save ChatGPT plan tokens in the OS secret store (pass --key-store file to store in a 0600 file instead).');
    }
  }
  if (keyStore === 'os') {
    throw new UsageError('No OS secret store is available on this machine (pass --key-store file to store in a 0600 file instead).');
  }
  await files.writeJson(metaPath, { ...meta, token_store: 'file', access_token, refresh_token: refresh_token || null });
  return { storage: 'file', account: null };
}

/** Load stored local ChatGPT plan tokens from metadata + OS secret store (or 0600 file). */
export async function loadOpenaiPlanTokens({ secrets, files, metaPath }) {
  const meta = await files.readJson(metaPath);
  if (!meta) return null;
  if (meta.token_store && meta.token_store !== 'file') {
    if (!secrets || secrets.backend !== meta.token_store) {
      throw new UsageError(`ChatGPT plan tokens are stored in ${meta.token_store}, which this system cannot reach.`);
    }
    const raw = await secrets.load(meta.token_store_account);
    if (!raw) throw new UsageError('ChatGPT plan tokens are missing from the OS secret store. Run `dba openai login` again.');
    const tokens = JSON.parse(raw);
    return { ...meta, access_token: tokens.access_token, refresh_token: tokens.refresh_token || null };
  }
  return meta;
}

/** Delete stored local ChatGPT plan tokens from the OS secret store and local metadata file. */
export async function clearOpenaiPlanTokens({ secrets, files, metaPath, profileName = 'default' }) {
  const meta = await files.readJson(metaPath);
  if (secrets) {
    const account = meta?.token_store_account || planSecretAccount(profileName);
    await secrets.remove(account).catch(() => {});
  }
  await files.remove(metaPath);
  return { cleared: Boolean(meta) };
}

/** Non-sensitive status summary (never includes raw access_token or refresh_token). */
export function publicOpenaiPlanStatus(record, now = Date.now()) {
  if (!record) return { signed_in: false };
  const nowS = Math.floor(now / 1000);
  return {
    signed_in: true,
    issuer: record.issuer || OPENAI_AUTH_ORIGIN,
    sub: record.sub || null,
    email: record.email || null,
    scope: record.scope || '',
    expires_at: record.expires_at ? new Date(record.expires_at * 1000).toISOString() : null,
    expired: Boolean(record.expires_at && record.expires_at <= nowS),
    has_refresh_token: Boolean(record.refresh_token),
    storage: record.token_store || 'file'
  };
}

/**
 * Call OpenAI's Responses API locally using the user's ChatGPT plan token. Enforces `store: false`
 * and `stream: true` as OpenAI's plan-usage terms require (OA §4.3, §14.4); never touches DBA.
 */
export async function callOpenaiPlanResponses({ accessToken, apiOrigin = 'https://api.openai.com', model = OPENAI_DEFAULT_MODEL, instructions, input, fetch = (...args) => globalThis.fetch(...args) }) {
  const base = openaiOrigin(apiOrigin);
  const res = await fetch(`${base}/v1/responses`, {
    method: 'POST', redirect: 'manual',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ model, instructions, input, store: false, stream: true })
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* plain text */ }
    throw new ApiError(parsed?.error?.message || `OpenAI answered HTTP ${res.status}`, parsed?.error?.code || 'openai_error', res.status);
  }
  const raw = await res.text();
  return extractStreamedText(raw);
}

/** The events of a server-sent event stream whose data is JSON, in order; anything else is skipped. */
function* streamEvents(raw) {
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    let event;
    try { event = JSON.parse(data); } catch { continue; }
    yield event;
  }
}

/** The text of a whole (not streamed) Responses answer. */
const responseText = answer => answer.output_text || (answer.output || []).flatMap(o => (o.content || []).map(c => c.text || '')).join('');

/** Assemble output text from an OpenAI Responses SSE stream (or plain JSON fallback). */
export function extractStreamedText(raw) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.startsWith('{')) return responseText(JSON.parse(trimmed));
  let text = '';
  let fallback = '';
  for (const ev of streamEvents(trimmed)) {
    if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') text += ev.delta;
    else if (ev.type === 'response.output_text.done' && typeof ev.text === 'string' && !text) fallback = ev.text;
    else if (ev.type === 'response.completed' && ev.response?.output_text && !text && !fallback) fallback = ev.response.output_text;
  }
  return text || fallback;
}

const DRAFT_INSTRUCTIONS = {
  grant: 'Draft a minimal, valid devicebasedauth.org grants JSON array (actions, optional resources, optional limits.spend_usd_per_month, optional when/where/require). Output JSON only.',
  manifest: 'Draft a minimal, valid devicebasedauth.org dba_app:1 manifest JSON object ({ dba_app: 1, name, purpose, origins, grants: [{ aud, actions, resources?, budget_usd_per_month }], budget_usd_per_month }). Output JSON only.'
};

/** System instructions for `dba openai draft --kind grant|manifest`. */
export function draftInstructions(kind) {
  if (!Object.hasOwn(DRAFT_INSTRUCTIONS, kind)) throw new UsageError('--kind must be "grant" or "manifest"');
  return DRAFT_INSTRUCTIONS[kind];
}
