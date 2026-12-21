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
import { cleanProxyPath, matchRule, READ } from './proxy-path.js';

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
async function verifyWebhookSignature(env, rawBody, signatureHeader) {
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
function actionsToPermissions(actions) {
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
function missingPermissions(granted = {}, needed = {}) {
  const missing = [];
  for (const [perm, level] of Object.entries(needed)) {
    const have = granted[perm];
    if (!have || (level === 'write' && have !== 'write')) missing.push(`${perm}:${level}`);
  }
  return missing;
}

/** Extract the first root field name from a GraphQL query/mutation (strict allow-list check). */
function parseGraphqlRootField(query) {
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

/** GraphQL: allow-listed operations only (GH §6.2). */
function matchGraphql(body) {
  const op = parseGraphqlRootField(body?.query);
  const action = op && Object.hasOwn(GRAPHQL_ALLOW, op) ? GRAPHQL_ALLOW[op] : null;
  assert(action, 'github_graphql_operation_not_allowed', `GraphQL operation "${op || 'unknown'}" is not in the proxy allow-list`, 403);
  const { repository_id: repo, org_id: org } = body?.variables ?? {};
  return { action, resources: [...(repo ? [`repo:${repo}`] : []), ...(org ? [`org:${org}`] : [])], permissions: actionsToPermissions([action]) };
}

// What paths outside a repository need, first match first (proxy-path.js, matchRule). Gists are the
// account's own, so they take the user's token (GH §6.3).
const GIST = { action: ['github:gists:read', 'github:gists:write'], userTokenRequired: true };
const ACCOUNT_RULES = [
  { path: /^gists$/, methods: ['POST'], ...GIST },
  { path: /^gists\/[A-Za-z0-9]+$/, methods: ['PATCH', 'DELETE'], ...GIST },
  { path: /^gists\/[A-Za-z0-9]+(?:\/[0-9a-f]{40})?$/, methods: READ, ...GIST },
  { path: /^orgs\/([^/]+)\/members(?:\/|$)/, methods: ['GET'], action: 'github:members:read' }
];

/** The repository a path names, by id or by name, and the path below it. */
function repositoryOf({ method, path }, repositories) {
  const byId = /^repositories\/(\d+)(?:\/(.*))?$/.exec(path);
  const [, named, subpath = ''] = byId ?? /^repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(path) ?? [];
  assert(named, 'github_path_not_allowed', `Proxying ${method} /${path} is not supported`, 403);
  const repo = resolveRepo(repositories, byId ? { id: named } : { full_name: named });
  assert(repo, 'github_repo_not_in_installation', 'Repository is not accessible by this GitHub installation', 404);
  return { repo, subpath };
}

const ref = raw => {
  const name = normalizeRef(raw);
  return name ? [`ref:${name}`] : [];
};
const CONTENTS = ['github:contents:read', 'github:contents:write'];

// What each path below a repository needs, besides the repository itself.
const REPO_RULES = [
  { path: /^$/, methods: READ, action: 'github:metadata:read' },
  { path: /^contents\/(.*)$/s, action: CONTENTS, resources: ([, file], { searchParams, body }) => [...(file ? [`path:${file}`] : []), ...ref(searchParams.get('ref') || body?.branch || body?.ref)] },
  { path: /^dispatches$/, methods: ['POST'], action: 'github:contents:write' },
  { path: /^(?:git|commits|releases|tarball|zipball)(?:\/|$)/, action: CONTENTS, resources: (match, { searchParams, body }) => ref(searchParams.get('ref') || body?.ref || body?.target_commitish) },
  { path: /^attestations\/sha256:[0-9a-f]{64}$/, methods: READ, action: 'github:contents:read' },
  { path: /^issues(?:\/|$)/, action: ['github:issues:read', 'github:issues:write'] },
  { path: /^pulls(?:\/|$)/, action: ['github:pulls:read', 'github:pulls:write'] },
  { path: /^check-(?:runs|suites)(?:\/|$)/, action: 'github:checks:write' },
  { path: /^statuses(?:\/|$)/, action: 'github:statuses:write' },
  { path: /^deployments(?:\/|$)/, action: 'github:deployments:write', resources: (match, { body }) => typeof body?.environment === 'string' && body.environment ? [`environment:${body.environment}`] : [] },
  { path: /^actions\/workflows\/([^/]+)\/dispatches$/, methods: ['POST'], action: 'github:actions:write', resources: ([, workflow], { body }) => [`workflow:${workflow}`, ...ref(body?.ref)] },
  { path: /^actions(?:\/|$)/, action: ['github:actions:read', 'github:actions:write'] },
  { path: /^pages(?:\/|$)/, action: 'github:pages:write' }
];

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
    const path = cleanProxyPath(rawPath);
    const qs = searchParams.toString();
    const upstreamUrl = `${API_ORIGIN}/${path}${qs ? `?${qs}` : ''}`;
    const request = { method: m, path, searchParams, body };
    if (path === 'graphql' && m === 'POST') return { ...matchGraphql(body), upstreamUrl };

    const account = matchRule(ACCOUNT_RULES, request);
    if (account) {
      const { rule: { userTokenRequired }, action, resources } = account;
      return { action, resources, ...(userTokenRequired ? { permissions: {}, userTokenRequired } : { permissions: actionsToPermissions([action]) }), upstreamUrl };
    }

    const { repo, subpath } = repositoryOf(request, repositories);
    const matched = matchRule(REPO_RULES, { ...request, path: subpath });
    assert(matched, 'github_path_not_allowed', `Proxying ${m} /${path} is not allowed`, 403);
    return {
      action: matched.action,
      resources: [`repo:${repo.id}`, ...matched.resources],
      repoId: String(repo.id),
      ownerId: repo.owner_id ? String(repo.owner_id) : undefined,
      permissions: actionsToPermissions([matched.action]),
      upstreamUrl
    };
  },

  actionsToPermissions,
  missingPermissions,
  verifyWebhookSignature
};
