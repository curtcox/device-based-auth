/**
 * Google Workspace operator-client adapter for VX3 (task B16 GO1, B17 VX3;
 * todo/google_integration.md §6–§7). Gated behind `google_operator_client`.
 *
 * - Google OAuth 2.0 code exchange, refresh-token exchange, and token revocation on disconnect
 * - Account-kind capability table (`workspace` vs `personal`, determined by `hd` hosted domain)
 * - Request matcher mapping `/api/v1/google/proxy/<service>/<path>` to `google:*` actions,
 *   fine-grained resources (`mailbox:`, `calendar:`, `file:`, `sheet:<id>/range:<range>`,
 *   `tasklist:`, `form:`, `space:`) and allow-listed `*.googleapis.com` hosts
 */
import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import googleDescriptor from '../google.js';
import { actionFor, flagEnabled } from '../registry.js';
import { MultipartBody } from './multipart.js';
import { generateKeyPair, importJwk, publicJwk, signJws } from '../../../packages/verify/src/jose.js';
import { HOUR_SECONDS } from '../../utils/time.js';

export const GOOGLE_USER_AGENT = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const ALLOWED_HOSTS = new Set(googleDescriptor.audience.hosts);

function hasControlChar(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

function cleanSubpath(raw) {
  const path = String(raw ?? '').replace(/^\/+/, '');
  assert(path.length > 0 && path.length <= 1024, 'invalid_path', 'Proxy path is empty or too long');
  assert(!path.includes('..') && !path.includes('\\') && !path.includes('//') && !hasControlChar(path), 'invalid_path', 'Proxy path contains forbidden segments or characters');
  return path;
}

/** Convert DBA `google:*` actions into `{ [googleScopeUrl]: true }`. */
export function actionsToPermissions(actions) {
  const perms = {};
  for (const action of actions) {
    const info = actionFor('google', action);
    if (info?.permission && info.permission.startsWith('https://')) perms[info.permission] = true;
  }
  return perms;
}

/** Check whether consented Google OAuth scopes cover all required scopes. */
export function missingPermissions(granted = {}, needed = {}) {
  const missing = [];
  for (const scope of Object.keys(needed)) {
    if (!granted[scope]) missing.push(scope);
  }
  return missing;
}

const NEW_FILE_FIELDS = new Set(['name', 'mimeType', 'parents', 'description']);
const NEW_FILE_PARAMS = new Set(['uploadType', 'fields', 'supportsAllDrives']);

/**
 * The `folder:<id>` a new Drive file goes into (B17 VX12 publish back): a multipart upload (only
 * the proxy's strict parse counts, see multipart.js) naming exactly one parent and only plain fields.
 */
function newFileFolder(searchParams, body) {
  const refuse = message => assert(false, 'google_path_not_allowed', message, 403);
  if (searchParams.get('uploadType') !== 'multipart' || [...searchParams.keys()].some(k => !NEW_FILE_PARAMS.has(k))) refuse('Create Drive files with uploadType=multipart only');
  if (!(body instanceof MultipartBody)) refuse('A new Drive file needs a multipart/related body: its JSON metadata, then its contents');
  const { metadata } = body;
  if (Object.keys(metadata).some(k => !NEW_FILE_FIELDS.has(k))) refuse('A new Drive file may set name, mimeType, parents and description only');
  const parents = metadata.parents;
  if (!Array.isArray(parents) || parents.length !== 1 || typeof parents[0] !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(parents[0])) refuse('A new Drive file names exactly one folder in parents');
  return `folder:${parents[0]}`;
}

function parseScopes(raw) {
  const perms = {};
  for (const s of String(raw || '').split(/\s+/).filter(Boolean)) perms[s] = true;
  return perms;
}

async function createDpopPrivateJwk() {
  const { privateKey } = await generateKeyPair(true);
  const jwk = await crypto.subtle.exportKey('jwk', privateKey);
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d };
}

async function signTokenDpop(dpopKey, nonce) {
  const key = await importJwk(dpopKey, 'sign');
  const payload = { jti: randomId('dp'), htm: 'POST', htu: TOKEN_URL, iat: Math.floor(Date.now() / 1000), ...(nonce ? { nonce } : {}) };
  return signJws({ typ: 'dpop+jwt', jwk: publicJwk(dpopKey) }, payload, key);
}

/** POST to Google's token endpoint, attaching a DPoP proof (with one use_dpop_nonce retry) when bound. */
async function postGoogleToken(env, form, dpopKey) {
  const send = async nonce => {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': GOOGLE_USER_AGENT };
    if (dpopKey) headers.DPoP = await signTokenDpop(dpopKey, nonce);
    const res = await vendorFetch(env)(TOKEN_URL, { method: 'POST', redirect: 'manual', headers, body: form.toString() });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };
  const first = await send();
  if (dpopKey && first.res.status === 400 && first.data.error === 'use_dpop_nonce') {
    const nonce = first.res.headers.get('DPoP-Nonce');
    if (nonce) return send(nonce);
  }
  return first;
}

export default {
  id: 'google',
  name: 'Google',
  flag: 'google_operator_client',
  requiresInstallationId: false,
  usesRepositories: false,
  usesUserRefresh: true,
  usesDpopRefresh: true,
  defaultAccept: 'application/json',
  audience: googleDescriptor.audience.name,
  namespace: googleDescriptor.audience.namespace,
  defaultInstance: googleDescriptor.instance.default,
  narrowableKinds: new Set(googleDescriptor.audience.narrowable),
  allowedHosts: ALLOWED_HOSTS,
  userAgent: GOOGLE_USER_AGENT,
  accountKinds: Object.freeze({
    workspace: { label: 'Google Workspace', features: ['gmail', 'calendar', 'drive', 'sheets', 'docs', 'slides', 'tasks', 'forms', 'chat', 'photos'] },
    personal: { label: 'Personal Google account', features: ['gmail', 'calendar', 'drive', 'sheets', 'docs', 'slides', 'tasks', 'forms', 'photos'] }
  }),

  authorizeUrl(env, state) {
    assert(env.GOOGLE_OPERATOR_CLIENT_ID, 'provider_not_configured', 'GOOGLE_OPERATOR_CLIENT_ID is not configured', 503);
    const url = new URL(AUTH_URL);
    url.searchParams.set('client_id', env.GOOGLE_OPERATOR_CLIENT_ID);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('scope', 'openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file');
    if (env.GOOGLE_OPERATOR_REDIRECT_URI) url.searchParams.set('redirect_uri', env.GOOGLE_OPERATOR_REDIRECT_URI);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  },

  async exchangeCode(env, code, body = {}) {
    assert(env.GOOGLE_OPERATOR_CLIENT_ID && env.GOOGLE_OPERATOR_CLIENT_SECRET, 'provider_not_configured', 'Google operator client credentials are not configured', 503);
    const form = new URLSearchParams({
      client_id: env.GOOGLE_OPERATOR_CLIENT_ID,
      client_secret: env.GOOGLE_OPERATOR_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      ...(body.redirect_uri || env.GOOGLE_OPERATOR_REDIRECT_URI ? { redirect_uri: body.redirect_uri || env.GOOGLE_OPERATOR_REDIRECT_URI } : {}),
      ...(body.code_verifier ? { code_verifier: body.code_verifier } : {})
    });
    const dpopKey = flagEnabled(env, 'google_dpop_refresh') ? await createDpopPrivateJwk() : null;
    const { res, data } = await postGoogleToken(env, form, dpopKey);
    assert(res.ok && data.access_token, 'google_oauth_failed', data.error_description || data.error || `Google answered HTTP ${res.status}`, 502);
    const now = Date.now();
    return {
      access_token: data.access_token,
      expires_at: now + (Number(data.expires_in) || HOUR_SECONDS) * 1000,
      refresh_token: data.refresh_token || null,
      scope: data.scope || '',
      ...(dpopKey && data.refresh_token ? { dpop_key: dpopKey } : {})
    };
  },

  async verifyInstallationAccess(env, userAccessToken, _installationId, tokenData = {}) {
    const res = await vendorFetch(env)(USERINFO_URL, {
      method: 'GET', redirect: 'manual',
      headers: { Authorization: `Bearer ${userAccessToken}`, Accept: 'application/json', 'User-Agent': GOOGLE_USER_AGENT }
    });
    const info = await res.json().catch(() => ({}));
    assert(res.ok && info.sub, 'google_profile_failed', info.error_description || `Google userinfo answered HTTP ${res.status}`, 502);
    const isWorkspace = Boolean(info.hd);
    return {
      id: String(info.sub),
      target: { id: String(info.sub), display: String(info.email || info.sub), ...(info.hd ? { hd: String(info.hd) } : {}) },
      account_kind: isWorkspace ? 'workspace' : 'personal',
      permissions: parseScopes(tokenData.scope),
      suspended: false,
      repositories: []
    };
  },

  handoutResources(install) {
    const resources = ['mailbox:me', 'calendar:primary'];
    if (install.target?.display?.includes('@')) resources.push(`mailbox:${install.target.display}`);
    return resources;
  },

  async mintUserScopedToken(env, storedToken, neededPerms, _install, dpopKey = null) {
    assert(env.GOOGLE_OPERATOR_CLIENT_ID && env.GOOGLE_OPERATOR_CLIENT_SECRET, 'provider_not_configured', 'Google operator client credentials are not configured', 503);
    assert(storedToken.refresh_token, 'google_invalid_grant', 'Google refresh token missing; reconnect Google', 401);
    const form = new URLSearchParams({
      client_id: env.GOOGLE_OPERATOR_CLIENT_ID,
      client_secret: env.GOOGLE_OPERATOR_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: storedToken.refresh_token
    });
    const { res, data } = await postGoogleToken(env, form, dpopKey);
    if (!res.ok || !data.access_token) {
      if (data.error === 'invalid_grant' || res.status === 400 || res.status === 401) {
        assert(false, 'google_invalid_grant', data.error_description || 'Google refresh token rejected; reconnect Google', 401);
      }
      assert(false, `google_${res.status}`, data.error_description || `Google answered HTTP ${res.status}`, 502);
    }
    const expMs = Date.now() + (Number(data.expires_in) || HOUR_SECONDS) * 1000;
    return {
      access_token: data.access_token,
      expires_at: new Date(expMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      expires_at_ms: expMs,
      permissions: parseScopes(data.scope || Object.keys(neededPerms).join(' ')),
      rotated_refresh_token: data.refresh_token || null
    };
  },

  async revokeUserToken(env, token) {
    try {
      const res = await vendorFetch(env)(REVOKE_URL, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': GOOGLE_USER_AGENT },
        body: new URLSearchParams({ token }).toString()
      });
      return res.ok;
    } catch { return false; }
  },

  /** Map `/api/v1/google/proxy/<service>/<path>` to `{ action, resources, permissions, upstreamUrl }`. */
  matchRequest(method, rawPath, searchParams, body) {
    const m = method.toUpperCase();
    const clean = cleanSubpath(rawPath);
    const qs = searchParams.toString();
    const qSuffix = qs ? `?${qs}` : '';
    const isRead = m === 'GET' || m === 'HEAD';

    let action = null;
    let upstreamUrl = null;
    const resources = [];

    if (/^gmail\/v1\/users\/([^/]+)\/messages\/send$/.test(clean) && m === 'POST') {
      const user = /^gmail\/v1\/users\/([^/]+)\//.exec(clean)[1];
      action = 'google:gmail:send';
      resources.push(`mailbox:${user}`);
      upstreamUrl = `https://gmail.googleapis.com/${clean}${qSuffix}`;
    } else if (/^calendar\/v3\/calendars\/([^/]+)\/events(?:\/|$)/.test(clean)) {
      const calId = /^calendar\/v3\/calendars\/([^/]+)\//.exec(clean)[1];
      action = isRead ? 'google:calendar:read' : 'google:calendar:write';
      resources.push(`calendar:${calId}`);
      upstreamUrl = `https://www.googleapis.com/${clean}${qSuffix}`;
    } else if (/^drive\/v3\/files\/([^/]+)(?:\/|$)/.test(clean)) {
      const fileId = /^drive\/v3\/files\/([^/]+)/.exec(clean)[1];
      action = isRead ? 'google:drive:read' : 'google:drive:write';
      resources.push(`file:${fileId}`);
      upstreamUrl = `https://www.googleapis.com/${clean}${qSuffix}`;
    } else if (/^upload\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.test(clean) && m === 'PATCH' && searchParams.get('uploadType') === 'media') {
      // New contents for an existing file (a new revision).
      const fileId = /^upload\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(clean)[1];
      action = 'google:drive:write';
      resources.push(`file:${fileId}`);
      upstreamUrl = `https://www.googleapis.com/${clean}${qSuffix}`;
    } else if (clean === 'upload/drive/v3/files' && m === 'POST') {
      // A new file in one folder: a multipart upload whose metadata part names that folder.
      resources.push(newFileFolder(searchParams, body));
      action = 'google:drive:write';
      upstreamUrl = `https://www.googleapis.com/${clean}${qSuffix}`;
    } else if (/^sheets\/v4\/spreadsheets\/([^/]+)\/values\/([^/]+?)(?::[A-Za-z]+)?$/.test(clean)) {
      const [, sheetId, range] = /^sheets\/v4\/spreadsheets\/([^/]+)\/values\/([^/]+?)(?::[A-Za-z]+)?$/.exec(clean);
      action = 'google:sheets:write';
      resources.push(`sheet:${sheetId}/range:${range}`, `file:${sheetId}`);
      upstreamUrl = `https://sheets.googleapis.com/v4/${clean.slice('sheets/v4/'.length)}${qSuffix}`;
    } else if (/^docs\/v1\/documents\/([^/:]+)(?::[A-Za-z]+)?$/.test(clean)) {
      const fileId = /^docs\/v1\/documents\/([^/:]+)/.exec(clean)[1];
      action = 'google:docs:write';
      resources.push(`file:${fileId}`);
      upstreamUrl = `https://docs.googleapis.com/v1/${clean.slice('docs/v1/'.length)}${qSuffix}`;
    } else if (/^slides\/v1\/presentations\/([^/:]+)(?::[A-Za-z]+)?$/.test(clean)) {
      const fileId = /^slides\/v1\/presentations\/([^/:]+)/.exec(clean)[1];
      action = 'google:slides:write';
      resources.push(`file:${fileId}`);
      upstreamUrl = `https://slides.googleapis.com/v1/${clean.slice('slides/v1/'.length)}${qSuffix}`;
    } else if (/^tasks\/v1\/lists\/([^/]+)\/tasks(?:\/|$)/.test(clean)) {
      const listId = /^tasks\/v1\/lists\/([^/]+)\//.exec(clean)[1];
      action = 'google:tasks:write';
      resources.push(`tasklist:${listId}`);
      upstreamUrl = `https://tasks.googleapis.com/${clean}${qSuffix}`;
    } else if (/^forms\/v1\/forms\/([^/]+)\/responses(?:\/|$)/.test(clean) && isRead) {
      const formId = /^forms\/v1\/forms\/([^/]+)\//.exec(clean)[1];
      action = 'google:forms:read';
      resources.push(`form:${formId}`);
      upstreamUrl = `https://forms.googleapis.com/v1/${clean.slice('forms/v1/'.length)}${qSuffix}`;
    } else if (/^chat\/v1\/spaces\/([^/]+)\/messages(?:\/|$)/.test(clean) && m === 'POST') {
      const spaceId = /^chat\/v1\/spaces\/([^/]+)\//.exec(clean)[1];
      action = 'google:chat:send';
      resources.push(`space:${spaceId}`);
      upstreamUrl = `https://chat.googleapis.com/v1/${clean.slice('chat/v1/'.length)}${qSuffix}`;
    } else if (/^photospicker\/v1\/(?:sessions(?:\/[A-Za-z0-9_-]+)?|mediaItems)$/.test(clean) && (isRead || (m === 'POST' && clean === 'photospicker/v1/sessions') || (m === 'DELETE' && clean !== 'photospicker/v1/sessions'))) {
      // Photos Picker: create a session, poll it, list what the user picked, delete it.
      action = 'google:photos:read';
      upstreamUrl = `https://photospicker.googleapis.com/${clean.slice('photospicker/'.length)}${qSuffix}`;
    } else if (/^photos\/media\/[A-Za-z0-9_\-/=]+$/.test(clean) && isRead) {
      // A picked item's bytes: its `baseUrl` path on lh3.googleusercontent.com, which needs the user's token.
      action = 'google:photos:read';
      upstreamUrl = `https://lh3.googleusercontent.com/${clean.slice('photos/media/'.length)}${qSuffix}`;
    } else {
      assert(false, 'google_path_not_allowed', `Proxying ${m} /${clean} is not supported`, 403);
    }

    return { action, resources, permissions: actionsToPermissions([action]), upstreamUrl };
  },

  actionsToPermissions,
  missingPermissions
};
