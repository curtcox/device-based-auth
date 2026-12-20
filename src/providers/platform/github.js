/**
 * GitHub App adapter for the VX3 operator-app data-platform core (task B12 GH1, B17 VX3;
 * todo/github_integration.md §5–§6).
 *
 * Implements the shared VX3 adapter contract:
 * - App JWT signing (RS256 PKCS#8 `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_ID`)
 * - OAuth code exchange & user-token refresh (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`)
 * - Installation verification through `GET /user/installations` (an installation_id alone proves nothing)
 * - Narrowed installation token minting (`POST /app/installations/:id/access_tokens`) and early
 *   revocation (`DELETE /installation/token`)
 * - Request matcher mapping REST & GraphQL paths to `github:*` actions and immutable `repo:<id>`
 *   plus fine-grained proxy-only resources (`ref:`, `path:`, `workflow:`, `environment:`)
 * - HMAC-SHA256 webhook verification (`GITHUB_WEBHOOK_SECRET`)
 */
import { assert } from '../../utils/errors.js';
import { b64u } from '../../../packages/verify/src/jose.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import githubDescriptor from '../github.js';
import { actionFor } from '../registry.js';
import { HOUR, HOUR_SECONDS } from '../../utils/time.js';

const encoder = new TextEncoder();
export const GITHUB_USER_AGENT = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const API_ORIGIN = 'https://api.github.com';
const WEB_ORIGIN = 'https://github.com';
const ALLOWED_PROXY_HOSTS = new Set(githubDescriptor.audience.hosts);

// GraphQL operations allow-list (GH §6.2): map root field name -> DBA action.
const GRAPHQL_ALLOW = Object.freeze({
  createDiscussion: 'github:discussions:write',
  addDiscussionComment: 'github:discussions:write',
  updateDiscussion: 'github:discussions:write',
  addProjectV2ItemById: 'github:projects:write',
  updateProjectV2ItemFieldValue: 'github:projects:write',
  deleteProjectV2Item: 'github:projects:write',
  repository: 'github:metadata:read',
  viewer: 'github:metadata:read'
});

let cachedAppKey = { pem: null, key: null };

async function importPkcs8Rsa(pem) {
  if (cachedAppKey.pem === pem && cachedAppKey.key) return cachedAppKey.key;
  const clean = String(pem || '').replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, '');
  assert(clean.length > 0, 'provider_not_configured', 'GITHUB_APP_PRIVATE_KEY is not configured', 503);
  const der = Uint8Array.from(atob(clean), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  cachedAppKey = { pem, key };
  return key;
}

/** Sign a short-lived (9-minute) RS256 GitHub App JWT (`iss = GITHUB_APP_ID`). */
export async function signAppJwt(env, now = Date.now()) {
  assert(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY, 'provider_not_configured', 'GitHub App credentials are not configured', 503);
  const key = await importPkcs8Rsa(env.GITHUB_APP_PRIVATE_KEY);
  const iat = Math.floor(now / 1000) - 60;
  const exp = iat + 600;
  const head = b64u(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = b64u(encoder.encode(JSON.stringify({ iat, exp, iss: String(env.GITHUB_APP_ID) })));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64u(sig)}`;
}

/** Constant-time HMAC-SHA256 verification of `X-Hub-Signature-256`. */
export async function verifyWebhookSignature(env, rawBody, signatureHeader) {
  assert(env.GITHUB_WEBHOOK_SECRET, 'provider_not_configured', 'GITHUB_WEBHOOK_SECRET is not configured', 503);
  if (typeof signatureHeader !== 'string' || !signatureHeader.startsWith('sha256=')) return false;
  const hex = signatureHeader.slice(7).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.GITHUB_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody)));
  const got = new Uint8Array(32);
  for (let i = 0; i < 32; i++) got[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= expected[i] ^ got[i];
  return diff === 0;
}

/** Convert DBA `github:*` action names into GitHub App `permissions` map (`{ contents: 'write', ... }`). */
export function actionsToPermissions(actions) {
  const perms = {};
  for (const action of actions) {
    const info = actionFor('github', action);
    if (!info) continue;
    const [perm, level] = info.permission.split(':');
    if (!perm || !level) continue;
    // 'write' dominates 'read'
    if (perms[perm] !== 'write') perms[perm] = level;
  }
  return perms;
}

/** Check whether an installation's granted permissions cover the requested permission map. */
export function missingPermissions(granted = {}, needed = {}) {
  const missing = [];
  for (const [perm, level] of Object.entries(needed)) {
    const have = granted[perm];
    if (!have || (level === 'write' && have !== 'write')) missing.push(`${perm}:${level}`);
  }
  return missing;
}

/** Extract the first root field name from a GraphQL query/mutation (strict allow-list check). */
export function parseGraphqlRootField(query) {
  if (typeof query !== 'string' || query.length > 32 * 1024) return null;
  // Strip single-line comments and find the first selection inside the outer `{ ... }`.
  const cleaned = query.replace(/#[^\n]*/g, ' ').trim();
  const brace = cleaned.indexOf('{');
  if (brace < 0) return null;
  const inner = cleaned.slice(brace + 1).trim();
  // Support optional alias (`alias: fieldName`)
  const match = /^(?:[A-Za-z_][A-Za-z0-9_]*\s*:\s*)?([A-Za-z_][A-Za-z0-9_]*)\b/.exec(inner);
  return match ? match[1] : null;
}

function hasControlChar(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function cleanProxySubpath(rawPath) {
  const path = String(rawPath ?? '').replace(/^\/+/, '');
  assert(path.length > 0 && path.length <= 1024, 'invalid_path', 'Proxy path is empty or too long');
  assert(!path.includes('..') && !path.includes('\\') && !path.includes('//') && !hasControlChar(path), 'invalid_path', 'Proxy path contains forbidden segments or characters');
  return path;
}

function resolveRepo(repositories, byIdOrName) {
  const values = Object.values(repositories || {});
  if (byIdOrName.id) return values.find(r => String(r.id) === String(byIdOrName.id)) ?? null;
  const target = byIdOrName.full_name.toLowerCase();
  return values.find(r => String(r.full_name).toLowerCase() === target) ?? null;
}

function normalizeRef(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('refs/') ? trimmed : `refs/heads/${trimmed}`;
}

export default {
  id: 'github',
  name: 'GitHub',
  flag: 'github_app',
  requiresInstallationId: true,
  usesRepositories: true,
  defaultAccept: 'application/vnd.github+json',
  audience: githubDescriptor.audience.name,
  namespace: githubDescriptor.audience.namespace,
  defaultInstance: githubDescriptor.instance.default,
  narrowableKinds: new Set(githubDescriptor.audience.narrowable),
  allowedHosts: ALLOWED_PROXY_HOSTS,
  userAgent: GITHUB_USER_AGENT,
  accountKinds: Object.freeze({
    user: { label: 'Personal account', features: ['repos', 'gists', 'actions', 'pages'] },
    org: { label: 'Organization', features: ['repos', 'actions', 'pages', 'members', 'projects'] }
  }),

  authorizeUrl(env, state) {
    assert(env.GITHUB_APP_SLUG, 'provider_not_configured', 'GITHUB_APP_SLUG is not configured', 503);
    const url = new URL(`${WEB_ORIGIN}/apps/${encodeURIComponent(env.GITHUB_APP_SLUG)}/installations/new`);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  },

  async exchangeCode(env, code) {
    assert(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET, 'provider_not_configured', 'GitHub OAuth client credentials are not configured', 503);
    const res = await vendorFetch(env)(`${WEB_ORIGIN}/login/oauth/access_token`, {
      method: 'POST', redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': GITHUB_USER_AGENT },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code })
    });
    const data = await res.json().catch(() => ({}));
    assert(res.ok && data.access_token, 'github_oauth_failed', data.error_description || data.error || `GitHub OAuth answered HTTP ${res.status}`, 502);
    const now = Date.now();
    return {
      access_token: data.access_token,
      expires_at: now + (Number(data.expires_in) || 8 * HOUR_SECONDS) * 1000,
      refresh_token: data.refresh_token || null,
      refresh_expires_at: data.refresh_token_expires_in ? now + Number(data.refresh_token_expires_in) * 1000 : null
    };
  },

  async refreshUserToken(env, refreshToken) {
    assert(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET, 'provider_not_configured', 'GitHub OAuth client credentials are not configured', 503);
    const res = await vendorFetch(env)(`${WEB_ORIGIN}/login/oauth/access_token`, {
      method: 'POST', redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': GITHUB_USER_AGENT },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: refreshToken })
    });
    const data = await res.json().catch(() => ({}));
    assert(res.ok && data.access_token, 'github_invalid_grant', data.error_description || 'GitHub refused to refresh the user token; reconnect GitHub', 401);
    const now = Date.now();
    return {
      access_token: data.access_token,
      expires_at: now + (Number(data.expires_in) || 8 * HOUR_SECONDS) * 1000,
      refresh_token: data.refresh_token || refreshToken,
      refresh_expires_at: data.refresh_token_expires_in ? now + Number(data.refresh_token_expires_in) * 1000 : null
    };
  },

  /**
   * Confirm via `GET /user/installations` that this GitHub user can see `installationId`,
   * then read its repositories by numeric id (GH §5.2: an installation_id alone never proves access).
   */
  async verifyInstallationAccess(env, userAccessToken, installationId) {
    const headers = { Authorization: `Bearer ${userAccessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': GITHUB_USER_AGENT };
    const instRes = await vendorFetch(env)(`${API_ORIGIN}/user/installations`, { method: 'GET', redirect: 'manual', headers });
    const instData = await instRes.json().catch(() => ({}));
    assert(instRes.ok && Array.isArray(instData.installations), 'github_install_check_failed', instData.message || `GitHub answered HTTP ${instRes.status}`, 502);
    const found = instData.installations.find(i => String(i.id) === String(installationId));
    assert(found, 'github_installation_not_accessible', 'Your GitHub account does not have access to that installation', 403);

    const repoRes = await vendorFetch(env)(`${API_ORIGIN}/user/installations/${encodeURIComponent(String(found.id))}/repositories`, { method: 'GET', redirect: 'manual', headers });
    const repoData = await repoRes.json().catch(() => ({}));
    const repos = repoRes.ok && Array.isArray(repoData.repositories) ? repoData.repositories : [];
    const accountKind = String(found.account?.type || '').toLowerCase() === 'organization' ? 'org' : 'user';
    return {
      id: String(found.id),
      target: { id: String(found.account?.id ?? ''), login: String(found.account?.login ?? ''), type: found.account?.type || 'User' },
      account_kind: accountKind,
      permissions: found.permissions || {},
      suspended: Boolean(found.suspended_at || found.suspended),
      repositories: repos.map(r => ({ id: String(r.id), full_name: String(r.full_name || ''), private: Boolean(r.private), owner_id: String(r.owner?.id ?? found.account?.id ?? '') }))
    };
  },

  async mintInstallationToken(env, installationId, { repository_ids, permissions }) {
    const jwt = await signAppJwt(env);
    const res = await vendorFetch(env)(`${API_ORIGIN}/app/installations/${encodeURIComponent(String(installationId))}/access_tokens`, {
      method: 'POST', redirect: 'manual',
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': GITHUB_USER_AGENT },
      body: JSON.stringify({ ...(repository_ids?.length ? { repository_ids: repository_ids.map(Number) } : {}), ...(permissions && Object.keys(permissions).length ? { permissions } : {}) })
    });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* handled below */ }
    if (!res.ok) {
      if (res.status === 429) {
        const retryAfter = Math.min(Number(res.headers.get('Retry-After')) || 60, HOUR_SECONDS);
        assert(false, 'github_throttled', data.message || 'GitHub rate limit exceeded', 429, { retry_after_s: retryAfter, github: { status: 429, message: data.message, documentation_url: data.documentation_url } });
      }
      assert(false, `github_${res.status}`, data.message || `GitHub answered HTTP ${res.status}`, res.status === 401 || res.status === 403 ? 502 : res.status, { github: { status: res.status, message: data.message, documentation_url: data.documentation_url } });
    }
    return {
      access_token: data.token,
      expires_at: data.expires_at,
      expires_at_ms: Date.parse(data.expires_at) || Date.now() + HOUR,
      permissions: data.permissions || permissions,
      repository_ids: (data.repositories || []).map(r => String(r.id))
    };
  },

  async revokeInstallationToken(env, token) {
    try {
      const res = await vendorFetch(env)(`${API_ORIGIN}/installation/token`, {
        method: 'DELETE', redirect: 'manual',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': GITHUB_USER_AGENT }
      });
      return res.ok || res.status === 204;
    } catch { return false; }
  },

  /**
   * Map a proxied GitHub API call to `{ action, resources, repoId?, permissions, userTokenRequired?, upstreamUrl }`.
   * Resolves every repository path to its immutable numeric id from the installation's repo list.
   */
  matchRequest(method, rawPath, searchParams, body, repositories) {
    const m = method.toUpperCase();
    const clean = cleanProxySubpath(rawPath);
    const qs = searchParams.toString();
    const upstreamUrl = `${API_ORIGIN}/${clean}${qs ? `?${qs}` : ''}`;

    // GraphQL (allow-listed operations only, GH §6.2)
    if (clean === 'graphql' && m === 'POST') {
      const op = parseGraphqlRootField(body?.query);
      const action = op && Object.hasOwn(GRAPHQL_ALLOW, op) ? GRAPHQL_ALLOW[op] : null;
      assert(action, 'github_graphql_operation_not_allowed', `GraphQL operation "${op || 'unknown'}" is not in the proxy allow-list`, 403);
      const resources = [];
      if (body?.variables?.repository_id) resources.push(`repo:${body.variables.repository_id}`);
      if (body?.variables?.org_id) resources.push(`org:${body.variables.org_id}`);
      return { action, resources, permissions: actionsToPermissions([action]), upstreamUrl };
    }

    // Account-level Gists (user token required, GH §6.3)
    if ((clean === 'gists' && m === 'POST') || (/^gists\/[A-Za-z0-9]+$/.test(clean) && (m === 'PATCH' || m === 'DELETE'))) {
      return { action: 'github:gists:write', resources: [], permissions: {}, userTokenRequired: true, upstreamUrl };
    }
    if (/^gists\/[A-Za-z0-9]+(?:\/[0-9a-f]{40})?$/.test(clean) && (m === 'GET' || m === 'HEAD')) {
      return { action: 'github:gists:read', resources: [], permissions: {}, userTokenRequired: true, upstreamUrl };
    }

    // Org members read
    const orgMembers = /^orgs\/([^/]+)\/members(?:\/|$)/.exec(clean);
    if (orgMembers && m === 'GET') {
      return { action: 'github:members:read', resources: [], permissions: actionsToPermissions(['github:members:read']), upstreamUrl };
    }

    // Repository endpoints: /repositories/<id>/... or /repos/<owner>/<repo>/...
    let repo; let subpath;
    const byId = /^repositories\/(\d+)(?:\/(.*))?$/.exec(clean);
    const byName = /^repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(clean);
    if (byId) {
      repo = resolveRepo(repositories, { id: byId[1] });
      subpath = byId[2] || '';
    } else if (byName) {
      repo = resolveRepo(repositories, { full_name: byName[1] });
      subpath = byName[2] || '';
    } else {
      assert(false, 'github_path_not_allowed', `Proxying ${m} /${clean} is not supported`, 403);
    }
    assert(repo, 'github_repo_not_in_installation', 'Repository is not accessible by this GitHub installation', 404);

    const resources = [`repo:${repo.id}`];
    const isRead = m === 'GET' || m === 'HEAD';
    let action = null;

    if (!subpath && isRead) {
      action = 'github:metadata:read';
    } else if (subpath.startsWith('contents/')) {
      action = isRead ? 'github:contents:read' : 'github:contents:write';
      const filePath = subpath.slice('contents/'.length);
      if (filePath) resources.push(`path:${filePath}`);
      const ref = normalizeRef(searchParams.get('ref') || body?.branch || body?.ref);
      if (ref) resources.push(`ref:${ref}`);
    } else if (subpath === 'dispatches' && m === 'POST') {
      action = 'github:contents:write';
    } else if (/^(?:git|commits|releases|tarball|zipball)(?:\/|$)/.test(subpath)) {
      action = isRead ? 'github:contents:read' : 'github:contents:write';
      const ref = normalizeRef(searchParams.get('ref') || body?.ref || body?.target_commitish);
      if (ref) resources.push(`ref:${ref}`);
    } else if (/^attestations\/sha256:[0-9a-f]{64}$/.test(subpath) && isRead) {
      action = 'github:contents:read';
    } else if (/^issues(?:\/|$)/.test(subpath)) {
      action = isRead ? 'github:issues:read' : 'github:issues:write';
    } else if (/^pulls(?:\/|$)/.test(subpath)) {
      action = isRead ? 'github:pulls:read' : 'github:pulls:write';
    } else if (/^check-(?:runs|suites)(?:\/|$)/.test(subpath)) {
      action = 'github:checks:write';
    } else if (/^statuses(?:\/|$)/.test(subpath)) {
      action = 'github:statuses:write';
    } else if (/^deployments(?:\/|$)/.test(subpath)) {
      action = 'github:deployments:write';
      if (typeof body?.environment === 'string' && body.environment) resources.push(`environment:${body.environment}`);
    } else if (/^actions\/workflows\/([^/]+)\/dispatches$/.test(subpath) && m === 'POST') {
      const wf = /^actions\/workflows\/([^/]+)\/dispatches$/.exec(subpath)[1];
      action = 'github:actions:write';
      resources.push(`workflow:${wf}`);
      const ref = normalizeRef(body?.ref);
      if (ref) resources.push(`ref:${ref}`);
    } else if (/^actions(?:\/|$)/.test(subpath)) {
      action = isRead ? 'github:actions:read' : 'github:actions:write';
    } else if (/^pages(?:\/|$)/.test(subpath)) {
      action = 'github:pages:write';
    } else {
      assert(false, 'github_path_not_allowed', `Proxying ${m} /${clean} is not allowed`, 403);
    }

    return {
      action,
      resources,
      repoId: String(repo.id),
      ownerId: repo.owner_id ? String(repo.owner_id) : undefined,
      permissions: actionsToPermissions([action]),
      upstreamUrl
    };
  },

  actionsToPermissions,
  missingPermissions,
  verifyWebhookSignature
};
