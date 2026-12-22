/**
 * Shared VX3 operator-app data-platform core (task B17 VX3; todo/vendor_integrations.md §4 VX3).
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
import { price } from '../../utils/pricing.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { flagEnabled, providerError } from '../registry.js';
import { providerDoName } from './provider-ids.js';
import { actionMatches } from '../../../packages/verify/src/grants.js';
import { requireRecentSignIn } from '../../auth/reverify.js';
import { recordMembership } from '../../services/rosters.js';
import { FACT_TTL_S } from './directory-sync.js';
import { trimGithubEvent } from './routes.js';
import { multipartBody } from './multipart.js';
import { withProviderHold } from './hold.js';
import { evaluateProviderAccess, grantHasProxyOnlyResources, allowedRepoIdsFromGrants } from './access.js';
import { HOUR, MINUTE, HOUR_SECONDS } from '../../utils/time.js';


export const PROXY_BASE_BYTES = 1024 * 1024; // 1 MiB included in provider_proxy
export const PROXY_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB hard cap

export function requireAdapterEnabled(adapter, env) {
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} operator app is not enabled yet (flag ${adapter.flag})`, 503);
}

export function chooseInstallation(adapter, installs, requestedId) {
  assert(installs.length > 0, `${adapter.id}_not_installed`, `No ${adapter.name} installation is linked to this account`, 404, { install_path: `/api/v1/${adapter.id}/install` });
  if (requestedId !== undefined && requestedId !== null && requestedId !== '') {
    const found = installs.find(i => String(i.id) === String(requestedId));
    assert(found, `${adapter.id}_not_installed`, `${adapter.name} installation ${requestedId} is not linked to this account`, 404);
    return found;
  }
  assert(installs.length === 1, 'installation_required', `More than one ${adapter.name} installation is linked; specify installation_id`, 409, { installations: installs.map(i => i.id) });
  return installs[0];
}

export function checkThrottle(adapter, throttle, now) {
  if (!throttle || throttle.until <= now) return;
  const retryAfter = Math.max(1, Math.ceil((throttle.until - now) / 1000));
  assert(false, `${adapter.id}_throttled`, `${adapter.name} rate limit active; retry after ${retryAfter}s`, 429, { retry_after_s: retryAfter, reset_at: throttle.reset_at });
}

export function parseThrottleUntil(response, now) {
  const retryAfter = response.headers.get('Retry-After');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs > 0) return now + Math.min(secs, HOUR_SECONDS) * 1000;
  }
  const remaining = response.headers.get('X-RateLimit-Remaining');
  const reset = Number(response.headers.get('X-RateLimit-Reset'));
  if ((response.status === 429 || remaining === '0') && Number.isFinite(reset) && reset * 1000 > now) {
    return Math.min(reset * 1000, now + HOUR);
  }
  return response.status === 429 ? now + MINUTE : null;
}

/** Return the install URL and account-kind capability table (`GET /api/v1/<vendor>/install`). */
export function installInfo(adapter, env) {
  requireAdapterEnabled(adapter, env);
  let authorizeUrl = null;
  let adminConsentUrl = null;
  try { authorizeUrl = adapter.authorizeUrl(env); } catch { authorizeUrl = null; }
  if (adapter.adminConsentUrl) {
    try { adminConsentUrl = adapter.adminConsentUrl(env); } catch { adminConsentUrl = null; }
  }
  return {
    provider: adapter.id,
    instance: adapter.defaultInstance,
    authorize_url: authorizeUrl,
    ...(adminConsentUrl ? { admin_consent_url: adminConsentUrl } : {}),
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
  if (adapter.requiresInstallationId) {
    assert(/^\d{1,20}$/.test(installationId), 'invalid_request', 'installation_id must be a numeric id');
  }
  assert(code.length >= 4 && code.length <= 2048, 'invalid_request', 'code is required');

  const userToken = await adapter.exchangeCode(env, code, body);
  const verified = await adapter.verifyInstallationAccess(env, userToken.access_token, installationId, userToken);
  const instance = adapter.defaultInstance;
  const doId = providerDoName(adapter.id, instance, verified.id);

  const { dpop_key, ...tokenOnly } = userToken;
  await rpc(env.PROVIDERS_DO, doId, 'put-user-token', {
    provider: adapter.id, instance, id: verified.id, account: auth.account, token: tokenOnly, ...(dpop_key ? { dpop_key } : {})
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
    ...(adapter.usesRepositories ? { repositories: Object.values(install.repositories || {}) } : {}),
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
  let revokedTokens = 0;
  if (adapter.revokeInstallationToken) {
    const { tokens } = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', { provider: adapter.id, instance, id, account: auth.account });
    await Promise.all(tokens.map(t => adapter.revokeInstallationToken(env, t.token)));
    revokedTokens = tokens.length;
  }
  if (adapter.revokeUserToken) {
    const { token } = await rpc(env.PROVIDERS_DO, doId, 'get-user-token', { provider: adapter.id, instance, id, account: auth.account });
    if (token?.refresh_token || token?.access_token) {
      await adapter.revokeUserToken(env, token.refresh_token || token.access_token);
    }
  }
  await rpc(env.PROVIDERS_DO, doId, 'unlink-account', { account: auth.account });
  const deleted = await rpc(env.ACCOUNTS, auth.account, 'provider-install-delete', { provider: adapter.id, instance, id });
  return { deleted: deleted.deleted, id, revoked_tokens: revokedTokens };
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
      await rpc(env.PROVIDERS_DO, doId, 'throttle-set', { until: Date.now() + Math.min(secs, HOUR_SECONDS) * 1000, reason: 'rate_limited' });
    }
    throw err;
  }
}

/**
 * The vendor token for one matched request (`matchRequest`'s permissions), the way the proxy gets
 * it: a narrowed user token, the stored user token, or a narrowed installation token. Shared with
 * imports (imports.js).
 */
export async function vendorTokenFor(adapter, env, doId, install, account, matched) {
  if (adapter.usesUserRefresh) {
    const missing = adapter.missingPermissions(install.permissions, matched.permissions);
    assert(missing.length === 0, `${adapter.id}_scope_missing`, `Installation lacks required permissions: ${missing.join(', ')}`, 403, { missing, grant_more: `/api/v1/${adapter.id}/install` });
    const { token, dpop_key } = await rpc(env.PROVIDERS_DO, doId, 'get-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account, include_dpop: Boolean(adapter.usesDpopRefresh) });
    assert(token?.refresh_token || token?.access_token, `${adapter.id}_scope_missing`, `No ${adapter.name} user token stored for this account; reconnect ${adapter.name}`, 403);
    const minted = await adapter.mintUserScopedToken(env, token, matched.permissions, install, dpop_key);
    if (minted.rotated_refresh_token && minted.rotated_refresh_token !== token.refresh_token) {
      await rpc(env.PROVIDERS_DO, doId, 'put-user-token', {
        provider: adapter.id, instance: install.instance, id: install.id, account,
        token: { ...token, access_token: minted.access_token, expires_at: minted.expires_at_ms, refresh_token: minted.rotated_refresh_token }
      });
    }
    return minted.access_token;
  } else if (matched.userTokenRequired) {
    const { token } = await rpc(env.PROVIDERS_DO, doId, 'get-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account });
    assert(token?.access_token, `${adapter.id}_scope_missing`, `No ${adapter.name} user token stored for this account; reconnect ${adapter.name}`, 403);
    if (token.expires_at && token.expires_at <= Date.now() + MINUTE && token.refresh_token) {
      const refreshed = await adapter.refreshUserToken(env, token.refresh_token);
      await rpc(env.PROVIDERS_DO, doId, 'put-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account, token: refreshed });
      return refreshed.access_token;
    } else {
      return token.access_token;
    }
  } else {
    const missing = adapter.missingPermissions(install.permissions, matched.permissions);
    assert(missing.length === 0, `${adapter.id}_scope_missing`, `Installation lacks required permissions: ${missing.join(', ')}`, 403, { missing, grant_more: `/api/v1/${adapter.id}/install` });
    const minted = await mintWithThrottle(adapter, env, doId, install.id, {
      ...(matched.repoId ? { repository_ids: [matched.repoId] } : {}),
      permissions: matched.permissions
    });
    return minted.access_token;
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
    const matching = payload.grants.filter(g =>
      requestedActions
        ? requestedActions.some(req => g.actions.some(a => actionMatches(a, req)))
        : g.actions.some(a => a.startsWith(`${adapter.namespace}:`))
    );
    assert(matching.length > 0, 'forbidden', `Credential has no ${adapter.name} grants for the requested actions`, 403);
    // Refuse handout if EVERY matching grant has proxy-only resources (ref, path, workflow, environment, drive, sheet, ...).
    const handoutEligible = matching.filter(g => !grantHasProxyOnlyResources(adapter, g));
    assert(handoutEligible.length > 0, `${adapter.id}_grant_too_narrow_for_token`, `This grant restricts fine-grained resources that a ${adapter.name} token cannot enforce; use /api/v1/${adapter.id}/proxy instead`, 403);
    grants = handoutEligible;
    if (!actions) actions = [...new Set(grants.flatMap(g => g.actions).filter(a => a.startsWith(`${adapter.namespace}:`)))];
  } else {
    assert(auth.session, 'forbidden', `Use a device/workload credential or session for ${adapter.name} token handout`, 403);
    assert(actions && actions.length > 0, 'invalid_request', 'actions is required when using a session');
  }

  const fee = price('provider_token');
  return withProviderHold(env, auth.account, { provider: adapter.id, kind: 'provider_token', amount: fee }, async ({ installations, charge }) => {
    const chosen = chooseInstallation(adapter, installations, body.installation_id);
    const doId = providerDoName(adapter.id, chosen.instance, chosen.id);
    const { install, throttle } = await rpc(env.PROVIDERS_DO, doId, 'get-install');
    assert(install && !install.revoked_at && !install.suspended, `${adapter.id}_not_installed`, `${adapter.name} installation ${chosen.id} is suspended or removed`, 409);
    checkThrottle(adapter, throttle, Date.now());

    const neededPerms = adapter.actionsToPermissions(actions);
    const missing = adapter.missingPermissions(install.permissions, neededPerms);
    assert(missing.length === 0, `${adapter.id}_scope_missing`, `Installation lacks required permissions: ${missing.join(', ')}`, 403, { missing, grant_more: `/api/v1/${adapter.id}/install` });
    const repoIds = adapter.usesRepositories ? allowedRepoIdsFromGrants(adapter, grants, install.repositories, requestedRepos) : [];
    if (auth.kind === 'device') {
      for (const a of actions) {
        const targetRepos = adapter.usesRepositories
          ? repoIds.map(id => `repo:${id}`)
          : adapter.handoutResources ? adapter.handoutResources(install, body) : [];
        evaluateProviderAccess(adapter, auth, a, targetRepos);
      }
    }

    let minted;
    if (adapter.usesUserRefresh) {
      const { token, dpop_key } = await rpc(env.PROVIDERS_DO, doId, 'get-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account: auth.account, include_dpop: Boolean(adapter.usesDpopRefresh) });
      assert(token?.refresh_token || token?.access_token, `${adapter.id}_scope_missing`, `No ${adapter.name} user token stored for this account; reconnect ${adapter.name}`, 403);
      minted = await adapter.mintUserScopedToken(env, token, neededPerms, install, dpop_key);
      if (minted.rotated_refresh_token && minted.rotated_refresh_token !== token.refresh_token) {
        await rpc(env.PROVIDERS_DO, doId, 'put-user-token', {
          provider: adapter.id, instance: install.instance, id: install.id, account: auth.account,
          token: { ...token, access_token: minted.access_token, expires_at: minted.expires_at_ms, refresh_token: minted.rotated_refresh_token }
        });
      }
    } else {
      minted = await mintWithThrottle(adapter, env, doId, install.id, { repository_ids: repoIds, permissions: neededPerms });
    }
    const charged = await charge(fee, { provider: adapter.id, installation_id: install.id });
    if (!adapter.usesUserRefresh) {
      await rpc(env.PROVIDERS_DO, doId, 'record-handed-token', {
        provider: adapter.id, instance: install.instance, id: install.id,
        cid: auth.device?.payload?.cid ?? null, account: auth.account,
        token: minted.access_token, expires_at: minted.expires_at_ms
      });
    }
    return {
      access_token: minted.access_token,
      expires_at: minted.expires_at,
      permissions: minted.permissions,
      ...(adapter.usesRepositories ? { repository_ids: minted.repository_ids.length ? minted.repository_ids : repoIds } : {}),
      installation_id: install.id,
      cost_microdollars: charged.charged
    };
  });
}

/** A proxied request's body: its bytes, its parsed JSON (or a multipart upload's metadata part), and its MiB past the first. */
async function readProxyBody(request, method) {
  if (['GET', 'HEAD', 'DELETE'].includes(method)) return { rawBody: new Uint8Array(0), parsedBody: null, extraMib: 0 };
  // Bytes, not text: an upload (a OneDrive file, a Drive revision) may be binary.
  const rawBody = new Uint8Array(await request.arrayBuffer());
  const size = rawBody.byteLength;
  assert(size <= PROXY_MAX_BYTES, 'body_too_large', `Proxy body exceeds ${PROXY_MAX_BYTES / (1024 * 1024)} MiB limit`, 413);
  const extraMib = size > PROXY_BASE_BYTES ? Math.ceil((size - PROXY_BASE_BYTES) / PROXY_BASE_BYTES) : 0;
  if (!size) return { rawBody, parsedBody: null, extraMib };
  // A multipart upload's metadata part (a new Drive file's parents); never a JSON body posing as one.
  let parsedBody = multipartBody(request.headers.get('Content-Type'), rawBody);
  if (!parsedBody) try { parsedBody = JSON.parse(new TextDecoder().decode(rawBody)); } catch { parsedBody = null; /* a non-JSON body is allowed if the endpoint accepts it */ }
  return { rawBody, parsedBody, extraMib };
}

/** The vendor's refusal in this API's error form (429 says when to try again). */
function proxyRefusal(adapter, response, text, dbaHeaders) {
  const headers = { ...dbaHeaders, 'Content-Type': 'application/json' };
  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After') || '60';
    return new Response(JSON.stringify({ error: `${adapter.name} rate limit exceeded`, code: `${adapter.id}_throttled`, retry_after_s: Number(retryAfter) || 60 }), { status: 429, headers: { ...headers, 'Retry-After': retryAfter } });
  }
  let detail = {};
  try { detail = JSON.parse(text); } catch { detail = { message: text.slice(0, 500) }; }
  const error = providerError(adapter.id, response.status, { status: response.status, message: detail.message, documentation_url: detail.documentation_url });
  return new Response(JSON.stringify(error), { status: response.status, headers });
}

/** What a proxied call sends the vendor: its own token, and only these of the caller's headers. */
function upstreamHeaders(adapter, request, { vendorToken, sent, etag }) {
  return {
    Authorization: `Bearer ${vendorToken}`,
    Accept: request.headers.get('Accept') || adapter.defaultAccept || 'application/json',
    'User-Agent': adapter.userAgent,
    ...(sent ? { 'Content-Type': request.headers.get('Content-Type') || 'application/json' } : {}),
    ...(etag ? { 'If-None-Match': etag } : {})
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
  const { rawBody, parsedBody, extraMib } = await readProxyBody(request, method);
  const sent = rawBody.byteLength > 0;
  const totalFee = price('provider_proxy') + extraMib * price('provider_proxy_mib');

  const requestedInstall = request.headers.get('DBA-Installation-Id') || url.searchParams.get('installation_id');
  // Strip DBA-only query parameter before forwarding to the vendor.
  const forwardParams = new URLSearchParams(url.searchParams);
  forwardParams.delete('installation_id');
  forwardParams.delete('dry_run');
  const cleanKeyPath = String(route.params.path ?? '').replace(/^\/+/, '');
  const etagKey = method === 'GET' ? `${auth.account}:${adapter.id}:${cleanKeyPath}${forwardParams.toString() ? `?${forwardParams.toString()}` : ''}` : null;

  return withProviderHold(env, auth.account, { provider: adapter.id, kind: 'provider_proxy', amount: totalFee }, async ({ installations, charge }) => {
    const chosen = chooseInstallation(adapter, installations, requestedInstall);
    const doId = providerDoName(adapter.id, chosen.instance, chosen.id);
    const { install, throttle, etag: cached } = await rpc(env.PROVIDERS_DO, doId, 'get-install', etagKey ? { etag_key: etagKey } : {});
    assert(install && !install.revoked_at && !install.suspended, `${adapter.id}_not_installed`, `${adapter.name} installation ${chosen.id} is suspended or removed`, 409);
    checkThrottle(adapter, throttle, Date.now());

    const matched = adapter.matchRequest(method, route.params.path, forwardParams, parsedBody, install.repositories);
    assert(adapter.allowedHosts.has(new URL(matched.upstreamUrl).hostname), 'host_not_allowed', 'Upstream host is not in the provider allow-list', 403);
    evaluateProviderAccess(adapter, auth, matched.action, matched.resources);

    const vendorToken = await vendorTokenFor(adapter, env, doId, install, auth.account, matched);

    let response;
    try {
      // redirect: 'manual' guarantees Authorization is NEVER forwarded to upload-session or redirect URLs.
      response = await vendorFetch(env)(matched.upstreamUrl, {
        method, redirect: 'manual', signal: AbortSignal.timeout(30_000),
        headers: upstreamHeaders(adapter, request, { vendorToken, sent, etag: cached?.etag }),
        ...(sent ? { body: rawBody } : {})
      });
    } catch {
      assert(false, `${adapter.id}_unreachable`, `${adapter.name} could not be reached`, 502);
    }

    const now = Date.now();
    const throttleUntil = parseThrottleUntil(response, now);
    if (throttleUntil) await rpc(env.PROVIDERS_DO, doId, 'throttle-set', { until: throttleUntil, reason: 'rate_limited' });

    const charged = await charge(totalFee, { provider: adapter.id, installation_id: install.id, action: matched.action, extra_mib: extraMib });
    const dbaHeaders = {
      'DBA-Cost-Microdollars': String(charged.charged),
      'DBA-Installation-Id': install.id,
      'Cache-Control': 'no-store'
    };

    if (response.status === 304 && cached) {
      return new Response(cached.body, { status: cached.status, headers: { ...dbaHeaders, 'Content-Type': cached.content_type || 'application/json', 'DBA-Cache': 'etag-304' } });
    }
    const respText = await response.text();
    if (!response.ok) return proxyRefusal(adapter, response, respText, dbaHeaders);

    const contentType = response.headers.get('Content-Type') || 'application/json';
    const etag = response.headers.get('ETag');
    if (etagKey && etag && response.status === 200) {
      await rpc(env.PROVIDERS_DO, doId, 'etag-put', { key: etagKey, etag, status: response.status, content_type: contentType, body: respText });
    }
    return new Response(respText, { status: response.status, headers: { ...dbaHeaders, 'Content-Type': contentType } });
  });
}


const idOf = object => object?.id ? String(object.id) : null;

/**
 * Org and team membership updates (GH7 / VX7) → RosterDO and offboarding: which organisation, team
 * and user an event is about, or null when it is not one. Facts live 3 days, as the daily
 * reconcile's (directory-github.js) that repairs missed deliveries.
 */
function membershipFact(event, payload) {
  const org = idOf(payload.organization);
  if (event === 'organization' && ['member_added', 'member_removed'].includes(payload.action)) {
    const user = idOf(payload.membership?.user);
    const role = payload.membership?.role === 'admin' ? { role: 'admin' } : {};
    return org && user ? { ids: { org_id: org, user_id: user }, user, fact: { org, ...role, member: payload.action === 'member_added' } } : null;
  }
  if (event === 'membership' && ['added', 'removed'].includes(payload.action)) {
    const team = idOf(payload.team); const user = idOf(payload.member);
    return org && team && user ? { ids: { org_id: org, team_id: team, user_id: user }, user, fact: { org, group: team, member: payload.action === 'added' } } : null;
  }
  return null;
}

/** An installation deleted, suspended or restored: its handed-out tokens go when it does. */
async function installationChanged(adapter, env, { doId, instId, payload }) {
  const { action } = payload;
  const { found } = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action });
  if (action !== 'unsuspend') {
    const { tokens } = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', { provider: adapter.id, instance: adapter.defaultInstance, id: instId });
    await Promise.all(tokens.map(t => adapter.revokeInstallationToken(env, t.token)));
  }
  return { action, installation_id: instId, found };
}

async function repositoriesChanged(adapter, env, { doId, instId, payload }) {
  const owner = idOf(payload.installation?.account) ?? undefined;
  const added = (payload.repositories_added || []).map(r => ({ id: String(r.id), full_name: r.full_name, private: Boolean(r.private), owner_id: owner }));
  const removed = (payload.repositories_removed || []).map(r => ({ id: String(r.id) }));
  const { updated } = await rpc(env.PROVIDERS_DO, doId, 'update-repos', { added, removed });
  return { installation_id: instId, updated };
}

async function authorizationRevoked(adapter, env, { doId, instId }) {
  const { found } = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action: 'revoked' });
  return { action: 'revoked', installation_id: instId, found };
}

/** VX4(a) event routes: dedupe by X-GitHub-Delivery, trim to <= 2 KiB, enqueue for alarm delivery. */
async function enqueueForRoutes(adapter, env, { doId, instId, payload, event, deliveryId }) {
  const trimmed = trimGithubEvent(event, deliveryId, instId, payload);
  const enqueued = await rpc(env.PROVIDERS_DO, doId, 'route-enqueue', {
    delivery_id: deliveryId, event_type: 'github.event', vendor_event: event,
    repo_id: trimmed.repoId, ref: trimmed.ref, trimmed_data: trimmed.data
  });
  return { installation_id: instId, ...enqueued };
}

/** What an installation's event changes here; the rest go to the account's event routes. */
function installationHandler(event, action) {
  if (event === 'installation' && ['deleted', 'suspend', 'unsuspend'].includes(action)) return installationChanged;
  if (event === 'installation_repositories') return repositoriesChanged;
  if (event === 'github_app_authorization' && action === 'revoked') return authorizationRevoked;
  return enqueueForRoutes;
}

/**
 * Receive and process a GitHub App lifecycle, membership (GH7/VX7) and routed (GH4/VX4(a))
 * webhook (`POST /api/v1/github/webhook`, PUBLIC). Verified by HMAC-SHA256 before any state change.
 */
export async function receiveGithubWebhook(adapter, request, env) {
  requireAdapterEnabled(adapter, env);
  const rawBody = await request.text();
  const valid = await adapter.verifyWebhookSignature(env, rawBody, request.headers.get('X-Hub-Signature-256'));
  assert(valid, 'invalid_signature', 'Webhook signature did not verify', 401);
  const event = request.headers.get('X-GitHub-Event') || '';
  const deliveryId = request.headers.get('X-GitHub-Delivery') || null;
  let payload;
  try { payload = JSON.parse(rawBody); } catch { assert(false, 'invalid_json', 'Webhook body is not valid JSON'); }
  assert(payload && typeof payload === 'object', 'invalid_json', 'Webhook body is not a JSON object');

  const about = membershipFact(event, payload);
  if (about) {
    const membership = await recordMembership(env, { provider: 'github', subject: about.user }, { provider: 'github', ...about.fact, ttl_s: FACT_TTL_S, source: 'github.webhook' });
    return { received: true, event, action: payload.action, ...about.ids, membership };
  }
  const instId = idOf(payload.installation);
  if (!instId) return { received: true, event, ignored: true };
  const doId = providerDoName(adapter.id, adapter.defaultInstance, instId);
  const handle = installationHandler(event, payload.action);
  return { received: true, event, ...await handle(adapter, env, { doId, instId, payload, event, deliveryId }) };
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
