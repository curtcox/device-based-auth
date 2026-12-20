/**
 * Microsoft Graph operator-app adapter for VX3 (task B15 MS1, B17 VX3;
 * todo/microsoft_integration.md §6–§7). Gated behind `microsoft_operator_app`.
 *
 * - Multi-tenant Entra v2.0 OAuth code exchange + scope-narrowed refresh-token exchange
 * - Account-kind capability table (`work` vs `personal`; MSA tenant id `9188040d-...` -> `personal`)
 * - Request matcher mapping Graph `/v1.0/...` paths to `ms:*` actions and fine-grained resources
 *   (`mailbox:`, `calendar:`, `drive:`, `drive:<id>/path:<glob>`, `drive:<id>/item:<item>/table:<name>`,
 *   `site:`, `list:`, `channel:`, `chat:`, `todo:`, `group:`)
 */
import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { mintWorkloadJwt, operatorSubject } from '../../services/workload-issuer.js';
import microsoftDescriptor from '../microsoft.js';
import { actionFor } from '../registry.js';
import { HOUR_SECONDS } from '../../utils/time.js';

export const MS_USER_AGENT = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
export const ENTRA_FIC_AUDIENCE = 'api://AzureADTokenExchange';
const JWT_BEARER_ASSERTION = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const LOGIN_ORIGIN = 'https://login.microsoftonline.com';
const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const MSA_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const ALLOWED_HOSTS = new Set(microsoftDescriptor.audience.hosts);

/** True when the Microsoft operator app has a client id plus either workload keys (FIC) or a fallback secret. */
export function msOperatorConfigured(env) {
  return Boolean(env.MS_OPERATOR_CLIENT_ID && (env.MS_OPERATOR_CLIENT_SECRET || env.WORKLOAD_KEYS || env.ENVIRONMENT === 'local'));
}

/**
 * Client authentication fields for Entra's `/oauth2/v2.0/token` endpoint (B15 MS1 §6.1, B17 VX2):
 * keyless RS256 Federated Identity Credential (`client_assertion` signed by DBA's workload issuer
 * for `dba:operator:microsoft` → `api://AzureADTokenExchange`) whenever `MS_OPERATOR_CLIENT_SECRET`
 * is unset or `MS_OPERATOR_AUTH_MODE === 'fic'`; falls back to `client_secret` only when explicitly set.
 */
export async function msOperatorClientAuth(env) {
  assert(env.MS_OPERATOR_CLIENT_ID, 'provider_not_configured', 'MS_OPERATOR_CLIENT_ID is not configured', 503);
  if (env.MS_OPERATOR_CLIENT_SECRET && env.MS_OPERATOR_AUTH_MODE !== 'fic') {
    return { client_id: env.MS_OPERATOR_CLIENT_ID, client_secret: env.MS_OPERATOR_CLIENT_SECRET };
  }
  const assertion = await mintWorkloadJwt(env, {
    sub: operatorSubject('microsoft'),
    aud: ENTRA_FIC_AUDIENCE,
    alg: 'RS256'
  });
  return {
    client_id: env.MS_OPERATOR_CLIENT_ID,
    client_assertion_type: JWT_BEARER_ASSERTION,
    client_assertion: assertion
  };
}

function hasControlChar(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

function cleanSubpath(raw) {
  const path = String(raw ?? '').replace(/^\/+/, '').replace(/^v1\.0\//, '');
  assert(path.length > 0 && path.length <= 1024, 'invalid_path', 'Proxy path is empty or too long');
  assert(!path.includes('..') && !path.includes('\\') && !path.includes('//') && !hasControlChar(path), 'invalid_path', 'Proxy path contains forbidden segments or characters');
  return path;
}

/** Convert DBA `ms:*` actions into `{ [graphScope]: true }`. */
export function actionsToPermissions(actions) {
  const perms = {};
  for (const action of actions) {
    const info = actionFor('microsoft', action);
    if (info?.permission) perms[info.permission] = true;
  }
  return perms;
}

/** Check whether consented Graph scopes cover all needed scopes (case-insensitive; *.ReadWrite implies *.Read). */
export function missingPermissions(granted = {}, needed = {}) {
  const have = new Set(Object.keys(granted).filter(k => granted[k]).map(k => k.toLowerCase()));
  const missing = [];
  for (const scope of Object.keys(needed)) {
    const low = scope.toLowerCase();
    const rw = low.endsWith('.read') ? `${low}write` : null;
    if (!have.has(low) && !(rw && have.has(rw))) missing.push(scope);
  }
  return missing;
}

function parseScopes(raw) {
  const perms = {};
  for (const s of String(raw || '').split(/\s+/).filter(Boolean)) {
    const clean = s.replace(/^https:\/\/graph\.microsoft\.com\//i, '');
    perms[clean] = true;
  }
  return perms;
}

export default {
  id: 'microsoft',
  name: 'Microsoft',
  flag: 'microsoft_operator_app',
  requiresInstallationId: false,
  usesRepositories: false,
  usesUserRefresh: true,
  defaultAccept: 'application/json',
  audience: microsoftDescriptor.audience.name,
  namespace: microsoftDescriptor.audience.namespace,
  defaultInstance: microsoftDescriptor.instance.default,
  narrowableKinds: new Set(microsoftDescriptor.audience.narrowable),
  allowedHosts: ALLOWED_HOSTS,
  userAgent: MS_USER_AGENT,
  accountKinds: Object.freeze({
    work: { label: 'Work or school (Microsoft 365)', features: ['mail', 'calendar', 'files', 'lists', 'teams', 'tasks', 'directory', 'excel', 'copilot'] },
    personal: { label: 'Personal Microsoft account', features: ['mail', 'calendar', 'files', 'tasks', 'excel'] }
  }),

  authorizeUrl(env, state) {
    assert(env.MS_OPERATOR_CLIENT_ID, 'provider_not_configured', 'MS_OPERATOR_CLIENT_ID is not configured', 503);
    const url = new URL(`${LOGIN_ORIGIN}/common/oauth2/v2.0/authorize`);
    url.searchParams.set('client_id', env.MS_OPERATOR_CLIENT_ID);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'offline_access openid profile User.Read Mail.Read Mail.Send Calendars.ReadWrite Files.ReadWrite');
    if (env.MS_OPERATOR_REDIRECT_URI) url.searchParams.set('redirect_uri', env.MS_OPERATOR_REDIRECT_URI);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  },

  /** Tenant admin-consent URL for org-wide scopes (GroupMember.Read.All, ExternalConnection/ExternalItem). */
  adminConsentUrl(env, state) {
    assert(env.MS_OPERATOR_CLIENT_ID, 'provider_not_configured', 'MS_OPERATOR_CLIENT_ID is not configured', 503);
    const url = new URL(`${LOGIN_ORIGIN}/common/adminconsent`);
    url.searchParams.set('client_id', env.MS_OPERATOR_CLIENT_ID);
    if (env.MS_OPERATOR_REDIRECT_URI) url.searchParams.set('redirect_uri', env.MS_OPERATOR_REDIRECT_URI);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  },

  async exchangeCode(env, code, body = {}) {
    const clientAuth = await msOperatorClientAuth(env);
    const form = new URLSearchParams({
      ...clientAuth,
      grant_type: 'authorization_code',
      code,
      ...(body.redirect_uri || env.MS_OPERATOR_REDIRECT_URI ? { redirect_uri: body.redirect_uri || env.MS_OPERATOR_REDIRECT_URI } : {}),
      ...(body.code_verifier ? { code_verifier: body.code_verifier } : {})
    });
    const res = await vendorFetch(env)(`${LOGIN_ORIGIN}/common/oauth2/v2.0/token`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': MS_USER_AGENT },
      body: form.toString()
    });
    const data = await res.json().catch(() => ({}));
    assert(res.ok && data.access_token, 'microsoft_oauth_failed', data.error_description || data.error || `Microsoft answered HTTP ${res.status}`, 502);
    const now = Date.now();
    return {
      access_token: data.access_token,
      expires_at: now + (Number(data.expires_in) || HOUR_SECONDS) * 1000,
      refresh_token: data.refresh_token || null,
      scope: data.scope || '',
      tid: data.tid || null
    };
  },

  async verifyInstallationAccess(env, userAccessToken, _installationId, tokenData = {}) {
    const res = await vendorFetch(env)(`${GRAPH_ORIGIN}/v1.0/me`, {
      method: 'GET', redirect: 'manual',
      headers: { Authorization: `Bearer ${userAccessToken}`, Accept: 'application/json', 'User-Agent': MS_USER_AGENT }
    });
    const me = await res.json().catch(() => ({}));
    assert(res.ok && me.id, 'microsoft_profile_failed', me.error?.message || `Graph /me answered HTTP ${res.status}`, 502);
    const tid = String(tokenData.tid || me.tenantId || MSA_TENANT);
    const isPersonal = tid.toLowerCase() === MSA_TENANT;
    return {
      id: `${tid}:${me.id}`,
      target: { id: String(me.id), tenant_id: tid, display: String(me.userPrincipalName || me.mail || me.displayName || me.id) },
      account_kind: isPersonal ? 'personal' : 'work',
      permissions: parseScopes(tokenData.scope),
      suspended: false,
      repositories: []
    };
  },

  handoutResources(install) {
    const resources = ['mailbox:me', 'calendar:me', 'todo:me'];
    if (install.target?.display?.includes('@')) resources.push(`mailbox:${install.target.display}`);
    return resources;
  },

  /** Exchange sealed refresh token for a scope-narrowed Graph access token. */
  async mintUserScopedToken(env, storedToken, neededPerms, install) {
    assert(storedToken.refresh_token, 'microsoft_invalid_grant', 'Microsoft refresh token missing; reconnect Microsoft', 401);
    const clientAuth = await msOperatorClientAuth(env);
    const have = new Map(Object.keys(install.permissions || {}).filter(k => install.permissions[k]).map(k => [k.toLowerCase(), k]));
    const scopes = Object.keys(neededPerms).map(s => {
      const low = s.toLowerCase();
      if (have.has(low)) return have.get(low);
      if (low.endsWith('.read') && have.has(`${low}write`)) return have.get(`${low}write`);
      return s;
    });
    const tenant = install.target?.tenant_id || 'common';
    const form = new URLSearchParams({
      ...clientAuth,
      grant_type: 'refresh_token',
      refresh_token: storedToken.refresh_token,
      scope: ['offline_access', ...scopes].join(' ')
    });
    const res = await vendorFetch(env)(`${LOGIN_ORIGIN}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': MS_USER_AGENT },
      body: form.toString()
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      if (data.error === 'invalid_grant' || res.status === 400 || res.status === 401) {
        assert(false, 'microsoft_invalid_grant', data.error_description || 'Microsoft refresh token rejected; reconnect Microsoft', 401);
      }
      assert(false, `microsoft_${res.status}`, data.error_description || `Microsoft answered HTTP ${res.status}`, 502);
    }
    const expMs = Date.now() + (Number(data.expires_in) || HOUR_SECONDS) * 1000;
    return {
      access_token: data.access_token,
      expires_at: new Date(expMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      expires_at_ms: expMs,
      permissions: parseScopes(data.scope || scopes.join(' ')),
      rotated_refresh_token: data.refresh_token || null
    };
  },

  /** Map a proxied Graph API path to `{ action, resources, permissions, upstreamUrl }`. */
  matchRequest(method, rawPath, searchParams) {
    const m = method.toUpperCase();
    const clean = cleanSubpath(rawPath);
    const qs = searchParams.toString();
    const upstreamUrl = `${GRAPH_ORIGIN}/v1.0/${clean}${qs ? `?${qs}` : ''}`;
    const isRead = m === 'GET' || m === 'HEAD';

    let action = null;
    const resources = [];

    if (clean === 'me/sendMail' && m === 'POST') {
      action = 'ms:mail:send'; resources.push('mailbox:me');
    } else if (/^me\/(?:messages|mailFolders)(?:\/|$)/.test(clean) && isRead) {
      action = 'ms:mail:read'; resources.push('mailbox:me');
    } else if (/^users\/([^/]+)\/sendMail$/.test(clean) && m === 'POST') {
      action = 'ms:mail:send'; resources.push(`mailbox:${/^users\/([^/]+)\//.exec(clean)[1]}`);
    } else if (/^users\/([^/]+)\/messages(?:\/|$)/.test(clean) && isRead) {
      action = 'ms:mail:read'; resources.push(`mailbox:${/^users\/([^/]+)\//.exec(clean)[1]}`);
    } else if (/^me\/(?:events|calendar|calendars)(?:\/|$)/.test(clean)) {
      action = isRead ? 'ms:calendar:read' : 'ms:calendar:write'; resources.push('calendar:me');
    } else if (/^me\/todo(?:\/|$)/.test(clean)) {
      action = 'ms:tasks:write'; resources.push('todo:me');
    } else if (/^drives\/([^/]+)\/items\/([^/]+)\/workbook\/tables\/([^/]+)(?:\/|$)/.test(clean)) {
      const [, driveId, itemId, tableName] = /^drives\/([^/]+)\/items\/([^/]+)\/workbook\/tables\/([^/]+)/.exec(clean);
      action = 'ms:excel:write';
      resources.push(`drive:${driveId}`, `drive:${driveId}/item:${itemId}/table:${tableName}`);
    } else if (/^drives\/([^/]+)\/root:\/([^:]+)(?::\/.*)?$/.test(clean)) {
      const [, driveId, filePath] = /^drives\/([^/]+)\/root:\/([^:]+)/.exec(clean);
      action = isRead ? 'ms:files:read' : 'ms:files:write';
      resources.push(`drive:${driveId}`, `drive:${driveId}/path:${filePath}`);
    } else if (/^drives\/([^/]+)(?:\/|$)/.test(clean)) {
      const [, driveId] = /^drives\/([^/]+)/.exec(clean);
      action = isRead ? 'ms:files:read' : 'ms:files:write';
      resources.push(`drive:${driveId}`);
    } else if (/^sites\/([^/]+)\/lists\/([^/]+)(?:\/|$)/.test(clean)) {
      const [, siteId, listId] = /^sites\/([^/]+)\/lists\/([^/]+)/.exec(clean);
      action = isRead ? 'ms:lists:read' : 'ms:lists:write';
      resources.push(`list:${siteId}/${listId}`);
    } else if (/^teams\/([^/]+)\/channels\/([^/]+)\/messages(?:\/|$)/.test(clean) && m === 'POST') {
      const [, teamId, channelId] = /^teams\/([^/]+)\/channels\/([^/]+)/.exec(clean);
      action = 'ms:teams:send';
      resources.push(`channel:${teamId}/${channelId}`);
    } else if (/^chats\/([^/]+)\/messages(?:\/|$)/.test(clean) && m === 'POST') {
      const [, chatId] = /^chats\/([^/]+)/.exec(clean);
      action = 'ms:teams:send';
      resources.push(`chat:${chatId}`);
    } else if (/^groups\/([^/]+)\/(?:members|transitiveMembers)(?:\/|$)/.test(clean) && isRead) {
      const [, groupId] = /^groups\/([^/]+)/.exec(clean);
      action = 'ms:directory:read';
      resources.push(`group:${groupId}`);
    } else if (/^users\/([^/]+)$/.test(clean) && isRead) {
      const [, userId] = /^users\/([^/]+)$/.exec(clean);
      action = 'ms:directory:read';
      resources.push(`user:${userId}`);
    } else if (clean === 'external/connections' && (isRead || m === 'POST')) {
      action = 'ms:copilot:connections';
      resources.push('connection:collection');
    } else if (/^external\/connections\/([A-Za-z0-9]{3,32})\/items\/([^/]+)$/.test(clean) && (isRead || m === 'PUT' || m === 'PATCH' || m === 'DELETE')) {
      const [, connId] = /^external\/connections\/([A-Za-z0-9]{3,32})\/items\//.exec(clean);
      action = 'ms:copilot:items';
      resources.push(`connection:${connId}`);
    } else if (/^external\/connections\/([A-Za-z0-9]{3,32})(?:\/(?:schema|operations\/[^/]+))?$/.test(clean) && (isRead || m === 'POST' || m === 'PATCH' || m === 'DELETE')) {
      const [, connId] = /^external\/connections\/([A-Za-z0-9]{3,32})/.exec(clean);
      action = 'ms:copilot:connections';
      resources.push(`connection:${connId}`);
    } else {
      assert(false, 'microsoft_path_not_allowed', `Proxying ${m} /v1.0/${clean} is not supported`, 403);
    }

    return { action, resources, permissions: actionsToPermissions([action]), upstreamUrl };
  },

  actionsToPermissions,
  missingPermissions
};
