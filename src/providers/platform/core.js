/**
 * Shared VX3 operator-app data-platform core (STATUS B17 VX3; todo/vendor_integrations.md §4 VX3).
 *
 * One vendor-neutral implementation serving every registered operator-app adapter (GitHub GH1
 * first; later Microsoft MS1 and Google GO1):
 * - Installation connect / list / disconnect (with encrypted user tokens in ProviderDO)
 * - Token handout (`POST /api/v1/<vendor>/token`) with narrowing and `*_grant_too_narrow_for_token`
 *   refusal when a grant specifies proxy-only fine-grained resources, plus early revocation tracking
 * - Grant-enforcing proxy (`GET|POST|PUT|PATCH|DELETE /api/v1/<vendor>/proxy/*path`) with host
 *   allow-list, body size cap + per-MiB pricing, ETag caching, `Retry-After` throttling,
 *   no `Authorization` on redirects, and VX1 error passthrough
 * - Webhook lifecycle handling (uninstall, suspend, repo updates, authorization revoked)
 */
import { assert, readJson } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { randomId } from '../../utils/ids.js';
import { price } from '../../utils/pricing.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { flagEnabled, parseResource, providerError } from '../registry.js';
import { providerDoName } from '../../durable-objects/provider-do.js';
import { evaluateGrants, actionMatches } from '../../../packages/verify/src/grants.js';
import { requireRecentSignIn } from '../../auth/reverify.js';
import { recordMembership } from '../../services/rosters.js';
import { trimGithubEvent } from './routes.js';

export const PROXY_BASE_BYTES = 1024 * 1024; // 1 MiB included in provider_proxy
export const PROXY_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB hard cap

function requireAdapterEnabled(adapter, env) {
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} operator app is not enabled yet (flag ${adapter.flag})`, 503);
}

/**
 * Evaluate whether `auth` allows `action` on ALL `resources` for `adapter.audience`.
 * Device/workload credentials must name `adapter.audience` in `aud` and pass every resource
 * (`repo:<id>`, `ref:...`, `path:...`, `workflow:...`, `environment:...`) against one matching grant.
 * Sessions are allowed directly (owner testing/UI); API keys are refused (provider access uses
 * device/workload credentials or an interactive session).
 */
export function evaluateProviderAccess(adapter, auth, action, resources = [], now = Math.floor(Date.now() / 1000)) {
  if (auth.session) return { allow: true, grants: null };
  assert(auth.kind === 'device' && auth.device?.payload, 'forbidden', `Use a device or workload credential for ${adapter.audience}`, 403);
  const payload = auth.device.payload;
  assert(payload.aud.includes(adapter.audience), 'wrong_audience', `Credential is not valid for ${adapter.audience}`, 403);
  const matching = [];
  for (let i = 0; i < payload.grants.length; i++) {
    const grant = payload.grants[i];
    if (!grant.actions.some(p => actionMatches(p, action))) continue;
    const checks = resources.length ? resources : [undefined];
    // For multi-resource checks (e.g. repo:<id> + path:<glob> + ref:<ref>), each resource kind
    // constrained by the grant must match at least one extracted resource of that kind, and any
    // repo resource must be covered by the grant's resources (or '*').
    const grantResources = grant.resources || ['*'];
    const ok = grantPassForResources(adapter, grant, grantResources, action, checks, auth, now);
    if (ok) matching.push(grant);
  }
  assert(matching.length > 0, 'forbidden', `This credential is not granted ${action}${resources.length ? ` on ${resources.join(', ')}` : ''}`, 403, { action, resources });
  return { allow: true, grants: matching };
}

/**
 * Check a single grant against `action` and the extracted resources of one request.
 * A grant's `resources` may contain patterns of different kinds (e.g. `["repo:10", "ref:refs/heads/main",
 * "path:docs/*"]`). Every resource kind the grant constrains MUST match the corresponding extracted
 * resource of the request (fail-closed if the request did not supply that kind); plus the grant
 * must pass time/where/net/attestation via `evaluateGrants`.
 */
function grantPassForResources(adapter, grant, grantResources, action, extractedResources, auth, now) {
  const ctxBase = { now, action, online: true, location: auth.device?.location, attestation: auth.device?.payload?.device?.attestation };
  if (grantResources.includes('*')) {
    return evaluateGrants([grant], { ...ctxBase, resource: extractedResources[0] }).allow;
  }
  // Group the grant's resource patterns by VX1 resource kind (repo, ref, path, workflow, environment, ...)
  const byKind = new Map();
  for (const pattern of grantResources) {
    const parsed = parseResource(adapter.id, pattern);
    const kind = parsed?.kind ?? pattern.split(':')[0];
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(pattern);
  }
  // Every kind constrained by the grant must be satisfied by at least one extracted resource.
  const extracted = extractedResources.filter(Boolean);
  for (const [, patterns] of byKind) {
    const synthetic = { ...grant, resources: patterns };
    const matched = extracted.some(res => evaluateGrants([synthetic], { ...ctxBase, resource: res }).allow);
    if (!matched) return false;
  }
  return true;
}

/** Does a grant constrain any resource kind that cannot be enforced by a handed-out vendor token? */
function grantHasProxyOnlyResources(adapter, grant) {
  for (const res of grant.resources || []) {
    if (res === '*') continue;
    const parsed = parseResource(adapter.id, res);
    const kind = parsed?.kind ?? res.split(':')[0];
    if (!adapter.narrowableKinds.has(kind)) return true;
  }
  return false;
}

/** Extract numeric repo ids allowed by a set of grants from an installation's repositories. */
function allowedRepoIdsFromGrants(adapter, grants, repositories, requestedIds) {
  const allInstallIds = Object.keys(repositories || {});
  const candidates = Array.isArray(requestedIds) && requestedIds.length
    ? requestedIds.map(String)
    : allInstallIds;
  for (const id of candidates) {
    assert(Object.hasOwn(repositories || {}, id), `${adapter.id}_repo_not_in_installation`, `Repository ${id} is not in this ${adapter.name} installation`, 404);
  }
  if (!grants) return candidates;
  const matched = candidates.filter(id => {
    const repo = repositories[id];
    return grants.some(g => {
      const resources = g.resources || ['*'];
      if (resources.includes('*')) return true;
      const repoPatterns = resources.filter(r => r.startsWith('repo:'));
      if (!repoPatterns.length) return true;
      return repoPatterns.some(p => {
        if (p === `repo:${id}`) return true;
        if (repo?.owner_id && p === `repo:${repo.owner_id}/*`) return true;
        return false;
      });
    });
  });
  assert(matched.length > 0, 'forbidden', 'None of the requested repositories are permitted by this credential', 403);
  return matched;
}

function chooseInstallation(adapter, installs, requestedId) {
  assert(installs.length > 0, `${adapter.id}_not_installed`, `No ${adapter.name} installation is linked to this account`, 404, { install_path: `/api/v1/${adapter.id}/install` });
  if (requestedId !== undefined && requestedId !== null && requestedId !== '') {
    const found = installs.find(i => String(i.id) === String(requestedId));
    assert(found, `${adapter.id}_not_installed`, `${adapter.name} installation ${requestedId} is not linked to this account`, 404);
    return found;
  }
  assert(installs.length === 1, 'installation_required', `More than one ${adapter.name} installation is linked; specify installation_id`, 409, { installations: installs.map(i => i.id) });
  return installs[0];
}

function checkThrottle(adapter, throttle, now) {
  if (!throttle || throttle.until <= now) return;
  const retryAfter = Math.max(1, Math.ceil((throttle.until - now) / 1000));
  assert(false, `${adapter.id}_throttled`, `${adapter.name} rate limit active; retry after ${retryAfter}s`, 429, { retry_after_s: retryAfter, reset_at: throttle.reset_at });
}

function parseThrottleUntil(response, now) {
  const retryAfter = response.headers.get('Retry-After');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs > 0) return now + Math.min(secs, 3600) * 1000;
  }
  const remaining = response.headers.get('X-RateLimit-Remaining');
  const reset = Number(response.headers.get('X-RateLimit-Reset'));
  if ((response.status === 429 || remaining === '0') && Number.isFinite(reset) && reset * 1000 > now) {
    return Math.min(reset * 1000, now + 3600_000);
  }
  return response.status === 429 ? now + 60_000 : null;
}

/** Return the install URL and account-kind capability table (`GET /api/v1/<vendor>/install`). */
export function installInfo(adapter, env) {
  requireAdapterEnabled(adapter, env);
  return {
    provider: adapter.id,
    instance: adapter.defaultInstance,
    authorize_url: env.GITHUB_APP_SLUG ? adapter.authorizeUrl(env) : null,
    account_kinds: adapter.accountKinds
  };
}

/** Connect a vendor installation after OAuth callback (`POST /api/v1/<vendor>/installations`). */
export async function connectInstallation(adapter, request, env, auth) {
  requireAdapterEnabled(adapter, env);
  requireRecentSignIn(auth, `connect a ${adapter.name} installation`);
  const body = await readJson(request, 8192);
  const installationId = String(body.installation_id ?? '').trim();
  const code = String(body.code ?? '').trim();
  assert(/^\d{1,20}$/.test(installationId), 'invalid_request', 'installation_id must be a numeric id');
  assert(code.length >= 4 && code.length <= 512, 'invalid_request', 'code is required');

  const userToken = await adapter.exchangeCode(env, code);
  const verified = await adapter.verifyInstallationAccess(env, userToken.access_token, installationId);
  const instance = adapter.defaultInstance;
  const doId = providerDoName(adapter.id, instance, verified.id);

  await rpc(env.PROVIDERS_DO, doId, 'put-user-token', {
    provider: adapter.id, instance, id: verified.id, account: auth.account, token: userToken
  });
  const install = await rpc(env.PROVIDERS_DO, doId, 'save-install', {
    provider: adapter.id, instance, id: verified.id,
    target: verified.target, account_kind: verified.account_kind,
    permissions: verified.permissions, repositories: verified.repositories,
    suspended: verified.suspended, account: auth.account
  });
  await rpc(env.ACCOUNTS, auth.account, 'provider-install-put', {
    provider: adapter.id, instance, id: verified.id,
    target: verified.target, account_kind: verified.account_kind
  });
  return {
    id: install.id, provider: install.provider, instance: install.instance,
    target: install.target, account_kind: install.account_kind,
    features: adapter.accountKinds[install.account_kind]?.features || [],
    permissions: install.permissions,
    repositories: Object.values(install.repositories || {}),
    suspended: install.suspended
  };
}

/** List linked installations for an account (`GET /api/v1/<vendor>/installations`). */
export async function listInstallations(adapter, env, auth) {
  requireAdapterEnabled(adapter, env);
  const { items } = await rpc(env.ACCOUNTS, auth.account, 'provider-install-list', { provider: adapter.id });
  const detailed = await Promise.all(items.map(async row => {
    const doId = providerDoName(adapter.id, row.instance, row.id);
    const { install } = await rpc(env.PROVIDERS_DO, doId, 'get-install');
    if (!install) return { ...row, suspended: true, revoked: true, permissions: {}, repositories: [] };
    return {
      id: install.id, provider: install.provider, instance: install.instance,
      target: install.target, account_kind: install.account_kind,
      features: adapter.accountKinds[install.account_kind]?.features || [],
      permissions: install.permissions,
      repositories: Object.values(install.repositories || {}),
      suspended: install.suspended,
      revoked: Boolean(install.revoked_at)
    };
  }));
  return { items: detailed };
}

/** Disconnect an installation and revoke its handed-out tokens (`DELETE /api/v1/<vendor>/installations/:id`). */
export async function disconnectInstallation(adapter, route, env, auth) {
  requireAdapterEnabled(adapter, env);
  requireRecentSignIn(auth, `disconnect a ${adapter.name} installation`);
  const id = String(route.params.id ?? '');
  const instance = adapter.defaultInstance;
  const doId = providerDoName(adapter.id, instance, id);
  const { tokens } = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', { provider: adapter.id, instance, id, account: auth.account });
  await Promise.all(tokens.map(t => adapter.revokeInstallationToken(env, t.token)));
  await rpc(env.PROVIDERS_DO, doId, 'unlink-account', { account: auth.account });
  const deleted = await rpc(env.ACCOUNTS, auth.account, 'provider-install-delete', { provider: adapter.id, instance, id });
  return { deleted: deleted.deleted, id, revoked_tokens: tokens.length };
}

/** Revoke handed-out vendor tokens early for a credential cid (`POST /api/v1/<vendor>/installations/:id/revoke-tokens`). */
export async function revokeHandedTokens(adapter, route, request, env, auth) {
  requireAdapterEnabled(adapter, env);
  const id = String(route.params.id ?? '');
  const body = await readJson(request, 4096).catch(() => ({}));
  const instance = adapter.defaultInstance;
  const doId = providerDoName(adapter.id, instance, id);
  const { items } = await rpc(env.ACCOUNTS, auth.account, 'provider-install-list', { provider: adapter.id });
  assert(items.some(i => String(i.id) === id), `${adapter.id}_not_installed`, `${adapter.name} installation ${id} is not linked to this account`, 404);
  const { tokens } = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', { provider: adapter.id, instance, id, cid: body.cid, account: auth.account });
  const results = await Promise.all(tokens.map(t => adapter.revokeInstallationToken(env, t.token)));
  return { revoked: results.filter(Boolean).length, total: tokens.length };
}

async function mintWithThrottle(adapter, env, doId, installId, params) {
  try {
    return await adapter.mintInstallationToken(env, installId, params);
  } catch (err) {
    if (err.status === 429) {
      const secs = Number(err.details?.retry_after_s) || 60;
      await rpc(env.PROVIDERS_DO, doId, 'throttle-set', { until: Date.now() + Math.min(secs, 3600) * 1000, reason: 'rate_limited' });
    }
    throw err;
  }
}

/**
 * Token handout (`POST /api/v1/<vendor>/token`, VX3 / GH §6.2):
 * Mint a narrowed short-lived vendor installation token. Refused with `<vendor>_grant_too_narrow_for_token`
 * when any grant names fine-grained proxy-only resources (`ref`, `path`, `workflow`, `environment`).
 */
export async function handoutToken(adapter, request, env, auth) {
  requireAdapterEnabled(adapter, env);
  const body = await readJson(request, 16 * 1024);
  const requestedActions = Array.isArray(body.actions) && body.actions.length ? body.actions : null;
  const requestedRepos = Array.isArray(body.repository_ids) ? body.repository_ids : null;

  let grants = null;
  let actions = requestedActions;
  if (auth.kind === 'device') {
    const payload = auth.device.payload;
    assert(payload.aud.includes(adapter.audience), 'wrong_audience', `Credential is not valid for ${adapter.audience}`, 403);
    const matching = payload.grants.filter(g => g.actions.some(a => a.startsWith(`${adapter.namespace}:`)));
    assert(matching.length > 0, 'forbidden', `Credential has no ${adapter.name} grants`, 403);
    // Refuse handout if EVERY matching grant has proxy-only resources (ref, path, workflow, environment).
    const handoutEligible = matching.filter(g => !grantHasProxyOnlyResources(adapter, g));
    assert(handoutEligible.length > 0, `${adapter.id}_grant_too_narrow_for_token`, `This grant restricts paths, refs, workflows or environments that a ${adapter.name} installation token cannot enforce; use /api/v1/${adapter.id}/proxy instead`, 403);
    grants = handoutEligible;
    if (!actions) actions = [...new Set(grants.flatMap(g => g.actions).filter(a => a.startsWith(`${adapter.namespace}:`)))];
  } else {
    assert(auth.session, 'forbidden', `Use a device/workload credential or session for ${adapter.name} token handout`, 403);
    assert(actions && actions.length > 0, 'invalid_request', 'actions is required when using a session');
  }

  const fee = price('provider_token');
  const preflight = await rpc(env.ACCOUNTS, auth.account, 'provider-preflight', { provider: adapter.id, amount: fee });
  const chosen = chooseInstallation(adapter, preflight.installations, body.installation_id);
  const doId = providerDoName(adapter.id, chosen.instance, chosen.id);
  const { install, throttle } = await rpc(env.PROVIDERS_DO, doId, 'get-install');
  assert(install && !install.revoked_at && !install.suspended, `${adapter.id}_not_installed`, `${adapter.name} installation ${chosen.id} is suspended or removed`, 409);
  checkThrottle(adapter, throttle, Date.now());

  const neededPerms = adapter.actionsToPermissions(actions);
  const missing = adapter.missingPermissions(install.permissions, neededPerms);
  assert(missing.length === 0, `${adapter.id}_scope_missing`, `Installation lacks required permissions: ${missing.join(', ')}`, 403, { missing, grant_more: `/api/v1/${adapter.id}/install` });
  const repoIds = allowedRepoIdsFromGrants(adapter, grants, install.repositories, requestedRepos);
  if (auth.kind === 'device') {
    for (const a of actions) {
      const targetRepos = repoIds.length ? repoIds.map(id => `repo:${id}`) : [];
      evaluateProviderAccess(adapter, auth, a, targetRepos);
    }
  }

  const minted = await mintWithThrottle(adapter, env, doId, install.id, { repository_ids: repoIds, permissions: neededPerms });
  const charged = await rpc(env.ACCOUNTS, auth.account, 'provider-charge', {
    id: `ptok-${randomId('chg')}`, kind: 'provider_token', amount: fee,
    detail: { provider: adapter.id, installation_id: install.id }
  });
  await rpc(env.PROVIDERS_DO, doId, 'record-handed-token', {
    provider: adapter.id, instance: install.instance, id: install.id,
    cid: auth.device?.payload?.cid ?? null, account: auth.account,
    token: minted.access_token, expires_at: minted.expires_at_ms
  });
  return {
    access_token: minted.access_token,
    expires_at: minted.expires_at,
    permissions: minted.permissions,
    repository_ids: minted.repository_ids.length ? minted.repository_ids : repoIds,
    installation_id: install.id,
    cost_microdollars: charged.charged
  };
}

/**
 * Grant-enforcing proxy (`GET|POST|PUT|PATCH|DELETE /api/v1/<vendor>/proxy/*path`, VX3 / GH §6.2).
 */
export async function proxyRequest(adapter, route, request, env, auth) {
  requireAdapterEnabled(adapter, env);
  assert(auth.session || (auth.kind === 'device' && auth.device?.payload), 'forbidden', `Use a device or workload credential for ${adapter.audience}`, 403);
  if (auth.kind === 'device') assert(auth.device.payload.aud.includes(adapter.audience), 'wrong_audience', `Credential is not valid for ${adapter.audience}`, 403);

  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const hasBody = !['GET', 'HEAD', 'DELETE'].includes(method);
  const rawBody = hasBody ? await request.text() : '';
  const bodyBytes = encoderSize(rawBody);
  assert(bodyBytes <= PROXY_MAX_BYTES, 'body_too_large', `Proxy body exceeds ${PROXY_MAX_BYTES / (1024 * 1024)} MiB limit`, 413);
  const extraMib = bodyBytes > PROXY_BASE_BYTES ? Math.ceil((bodyBytes - PROXY_BASE_BYTES) / PROXY_BASE_BYTES) : 0;
  const totalFee = price('provider_proxy') + extraMib * price('provider_proxy_mib');

  let parsedBody = null;
  if (rawBody) {
    try { parsedBody = JSON.parse(rawBody); } catch { /* non-JSON body allowed if endpoint accepts it */ }
  }

  const requestedInstall = request.headers.get('DBA-Installation-Id') || url.searchParams.get('installation_id');
  // Strip DBA-only query parameter before forwarding to the vendor.
  const forwardParams = new URLSearchParams(url.searchParams);
  forwardParams.delete('installation_id');
  forwardParams.delete('dry_run');
  const cleanKeyPath = String(route.params.path ?? '').replace(/^\/+/, '');
  const etagKey = method === 'GET' ? `${auth.account}:${adapter.id}:${cleanKeyPath}${forwardParams.toString() ? `?${forwardParams.toString()}` : ''}` : null;

  const preflight = await rpc(env.ACCOUNTS, auth.account, 'provider-preflight', { provider: adapter.id, amount: totalFee });
  const chosen = chooseInstallation(adapter, preflight.installations, requestedInstall);
  const doId = providerDoName(adapter.id, chosen.instance, chosen.id);
  const { install, throttle, etag: cached } = await rpc(env.PROVIDERS_DO, doId, 'get-install', etagKey ? { etag_key: etagKey } : {});
  assert(install && !install.revoked_at && !install.suspended, `${adapter.id}_not_installed`, `${adapter.name} installation ${chosen.id} is suspended or removed`, 409);
  checkThrottle(adapter, throttle, Date.now());

  const matched = adapter.matchRequest(method, route.params.path, forwardParams, parsedBody, install.repositories);
  assert(adapter.allowedHosts.has(new URL(matched.upstreamUrl).hostname), 'host_not_allowed', 'Upstream host is not in the provider allow-list', 403);
  evaluateProviderAccess(adapter, auth, matched.action, matched.resources);

  let vendorToken;
  if (matched.userTokenRequired) {
    const { token } = await rpc(env.PROVIDERS_DO, doId, 'get-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account: auth.account });
    assert(token?.access_token, `${adapter.id}_scope_missing`, `No ${adapter.name} user token stored for this account; reconnect ${adapter.name}`, 403);
    if (token.expires_at && token.expires_at <= Date.now() + 60_000 && token.refresh_token) {
      const refreshed = await adapter.refreshUserToken(env, token.refresh_token);
      await rpc(env.PROVIDERS_DO, doId, 'put-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account: auth.account, token: refreshed });
      vendorToken = refreshed.access_token;
    } else {
      vendorToken = token.access_token;
    }
  } else {
    const missing = adapter.missingPermissions(install.permissions, matched.permissions);
    assert(missing.length === 0, `${adapter.id}_scope_missing`, `Installation lacks required permissions: ${missing.join(', ')}`, 403, { missing, grant_more: `/api/v1/${adapter.id}/install` });
    const minted = await mintWithThrottle(adapter, env, doId, install.id, {
      ...(matched.repoId ? { repository_ids: [matched.repoId] } : {}),
      permissions: matched.permissions
    });
    vendorToken = minted.access_token;
  }

  const upstreamHeaders = {
    Authorization: `Bearer ${vendorToken}`,
    Accept: request.headers.get('Accept') || 'application/vnd.github+json',
    'User-Agent': adapter.userAgent,
    ...(hasBody && rawBody ? { 'Content-Type': request.headers.get('Content-Type') || 'application/json' } : {}),
    ...(cached?.etag ? { 'If-None-Match': cached.etag } : {})
  };

  let response;
  try {
    // redirect: 'manual' guarantees Authorization is NEVER forwarded to upload-session or redirect URLs.
    response = await vendorFetch(env)(matched.upstreamUrl, {
      method, redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: upstreamHeaders,
      ...(hasBody && rawBody ? { body: rawBody } : {})
    });
  } catch {
    assert(false, `${adapter.id}_unreachable`, `${adapter.name} could not be reached`, 502);
  }

  const now = Date.now();
  const throttleUntil = parseThrottleUntil(response, now);
  if (throttleUntil) await rpc(env.PROVIDERS_DO, doId, 'throttle-set', { until: throttleUntil, reason: 'rate_limited' });

  const charged = await rpc(env.ACCOUNTS, auth.account, 'provider-charge', {
    id: `pprx-${randomId('chg')}`, kind: 'provider_proxy', amount: totalFee,
    detail: { provider: adapter.id, installation_id: install.id, action: matched.action, extra_mib: extraMib }
  });
  const dbaHeaders = {
    'DBA-Cost-Microdollars': String(charged.charged),
    'DBA-Installation-Id': install.id,
    'Cache-Control': 'no-store'
  };

  if (response.status === 304 && cached) {
    return new Response(cached.body, { status: cached.status, headers: { ...dbaHeaders, 'Content-Type': cached.content_type || 'application/json', 'DBA-Cache': 'etag-304' } });
  }
  const respText = await response.text();
  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After') || '60';
    return new Response(JSON.stringify({ error: `${adapter.name} rate limit exceeded`, code: `${adapter.id}_throttled`, retry_after_s: Number(retryAfter) || 60 }), {
      status: 429, headers: { ...dbaHeaders, 'Content-Type': 'application/json', 'Retry-After': retryAfter }
    });
  }
  if (!response.ok) {
    let detail = {};
    try { detail = JSON.parse(respText); } catch { detail = { message: respText.slice(0, 500) }; }
    const errBody = providerError(adapter.id, response.status, { status: response.status, message: detail.message, documentation_url: detail.documentation_url });
    return new Response(JSON.stringify(errBody), { status: response.status, headers: { ...dbaHeaders, 'Content-Type': 'application/json' } });
  }

  const contentType = response.headers.get('Content-Type') || 'application/json';
  const etag = response.headers.get('ETag');
  if (etagKey && etag && response.status === 200) {
    await rpc(env.PROVIDERS_DO, doId, 'etag-put', { key: etagKey, etag, status: response.status, content_type: contentType, body: respText });
  }
  return new Response(respText, { status: response.status, headers: { ...dbaHeaders, 'Content-Type': contentType } });
}

function encoderSize(str) { return new TextEncoder().encode(str).byteLength; }

/**
 * Receive and process a GitHub App lifecycle, membership (GH7/VX7) and routed (GH4/VX4(a))
 * webhook (`POST /api/v1/github/webhook`, PUBLIC). Verified by HMAC-SHA256 before any state change.
 */
export async function receiveGithubWebhook(adapter, request, env) {
  requireAdapterEnabled(adapter, env);
  const rawBody = await request.text();
  const sig = request.headers.get('X-Hub-Signature-256');
  const valid = await adapter.verifyWebhookSignature(env, rawBody, sig);
  assert(valid, 'invalid_signature', 'Webhook signature did not verify', 401);
  const event = request.headers.get('X-GitHub-Event') || '';
  const deliveryId = request.headers.get('X-GitHub-Delivery') || null;
  let payload;
  try { payload = JSON.parse(rawBody); } catch { assert(false, 'invalid_json', 'Webhook body is not valid JSON'); }

  // GH7 / VX7 membership webhook adapter (org and team membership updates -> RosterDO + offboarding).
  if (event === 'organization' && ['member_added', 'member_removed'].includes(payload.action)) {
    const orgId = payload.organization?.id ? String(payload.organization.id) : null;
    const userId = payload.membership?.user?.id ? String(payload.membership.user.id) : null;
    if (orgId && userId) {
      const role = payload.membership?.role === 'admin' ? 'admin' : undefined;
      const membership = await recordMembership(env, { provider: 'github', subject: userId }, {
        provider: 'github', org: orgId, ...(role ? { role } : {}),
        member: payload.action === 'member_added', source: 'github.webhook'
      });
      return { received: true, event, action: payload.action, org_id: orgId, user_id: userId, membership };
    }
  }
  if (event === 'membership' && ['added', 'removed'].includes(payload.action)) {
    const orgId = payload.organization?.id ? String(payload.organization.id) : null;
    const teamId = payload.team?.id ? String(payload.team.id) : null;
    const userId = payload.member?.id ? String(payload.member.id) : null;
    if (orgId && teamId && userId) {
      const membership = await recordMembership(env, { provider: 'github', subject: userId }, {
        provider: 'github', org: orgId, group: teamId,
        member: payload.action === 'added', source: 'github.webhook'
      });
      return { received: true, event, action: payload.action, org_id: orgId, team_id: teamId, user_id: userId, membership };
    }
  }

  const instId = payload.installation?.id ? String(payload.installation.id) : null;
  const instance = adapter.defaultInstance;
  if (!instId) return { received: true, event, ignored: true };
  const doId = providerDoName(adapter.id, instance, instId);

  if (event === 'installation' && ['deleted', 'suspend', 'unsuspend'].includes(payload.action)) {
    const result = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action: payload.action });
    if (payload.action === 'deleted' || payload.action === 'suspend') {
      const { tokens } = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', { provider: adapter.id, instance, id: instId });
      await Promise.all(tokens.map(t => adapter.revokeInstallationToken(env, t.token)));
    }
    return { received: true, event, action: payload.action, installation_id: instId, found: result.found };
  }
  if (event === 'installation_repositories') {
    const added = (payload.repositories_added || []).map(r => ({ id: String(r.id), full_name: r.full_name, private: Boolean(r.private), owner_id: payload.installation?.account?.id ? String(payload.installation.account.id) : undefined }));
    const removed = (payload.repositories_removed || []).map(r => ({ id: String(r.id) }));
    const result = await rpc(env.PROVIDERS_DO, doId, 'update-repos', { added, removed });
    return { received: true, event, installation_id: instId, updated: result.updated };
  }
  if (event === 'github_app_authorization' && payload.action === 'revoked') {
    const result = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action: 'revoked' });
    return { received: true, event, action: 'revoked', installation_id: instId, found: result.found };
  }

  // VX4(a) event routes: dedupe by X-GitHub-Delivery, trim to <= 2 KiB, enqueue for alarm delivery.
  const trimmed = trimGithubEvent(event, deliveryId, instId, payload);
  const enqueued = await rpc(env.PROVIDERS_DO, doId, 'route-enqueue', {
    delivery_id: deliveryId, event_type: 'github.event', vendor_event: event,
    repo_id: trimmed.repoId, ref: trimmed.ref, trimmed_data: trimmed.data
  });
  return { received: true, event, installation_id: instId, ...enqueued };
}

/**
 * Best-effort early revocation of handed-out vendor tokens when one or more DBA credentials are
 * revoked (GH §6.2). Only runs when the account actually has linked provider installations.
 */
export async function revokeTokensForCids(env, account, installs, cids, adapters) {
  if (!env.PROVIDERS_DO || !installs?.length || !cids?.length) return 0;
  let revoked = 0;
  for (const inst of installs) {
    const adapter = adapters[inst.provider];
    if (!adapter?.revokeInstallationToken) continue;
    const doId = providerDoName(inst.provider, inst.instance, inst.id);
    for (const cid of cids) {
      try {
        const { tokens } = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', {
          provider: inst.provider, instance: inst.instance, id: inst.id, cid, account
        });
        const done = await Promise.all(tokens.map(t => adapter.revokeInstallationToken(env, t.token)));
        revoked += done.filter(Boolean).length;
      } catch { /* best-effort: DBA credential is already revoked */ }
    }
  }
  return revoked;
}
