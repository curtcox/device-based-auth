/**
 * Vendor-subscription ("watch") event routes for VX4(a) (task B17 VX4, B15 MS4, B16 GO4;
 * todo/vendor_integrations.md §4 VX4(a)). GitHub sends every App event unasked; Microsoft Graph and
 * Google only send what DBA subscribed to, so each of their routes owns one vendor subscription:
 *
 * - Creating a route opens the subscription with the owner's stored user token (Graph checks the
 *   notification URL by a validation echo first) and charges `trust_change`, as a GitHub route.
 * - Its secret (Graph `clientState`, Google channel token) is random per subscription and kept
 *   only as a SHA-256 digest; every delivery must present it. A Pub/Sub source (Forms) has none:
 *   its deliveries prove themselves by Google's signed push token instead (`pubsub-push.js`).
 * - The ProviderDO alarm renews it at two-thirds of its lifetime (Graph: PATCH the expiry; Google:
 *   open a new channel and stop the old), recreates it when Graph removed it, and charges
 *   `provider_watch` once per 30 days of renewals. A 402 or a refused refresh token stops the
 *   route (`status`), which the owner sees in the route list.
 * - Deleting the route removes the subscription at the vendor (best effort).
 * - A Gmail mailbox route lives on a workspace link instead of a sign-in (`watch-google-gmail.js`):
 *   its ProviderDO is the link's, and it acts with a delegated token the AccountDO mints for that
 *   one mailbox. A link that stops working (deleted, refused, the mailbox or scope no longer in it)
 *   stops its routes.
 *
 * Deliveries carry a trimmed copy of what changed, read by the ProviderDO alarm with the owner's
 * token (`watch-sync.js`): the named item (mail, events, Drive files), or every item changed since
 * the route's cursor (Graph delta for drives and lists, Calendar sync tokens), which also catches
 * up after `missed` and after a subscription is recreated. Consumers read more through the VX3
 * proxy with their own grant.
 */
import { assert, readJson, readText } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { randomId } from '../../utils/ids.js';
import { price } from '../../utils/pricing.js';
import { flagEnabled } from '../registry.js';
import { providerDoName } from '../../durable-objects/provider-do.js';
import { sealProviderSecret, unsealProviderSecret, unsealProviderDpopKey } from '../../services/sealing.js';
import { issuerName } from '../../services/issuer.js';
import { requireRecentSignIn } from '../../auth/reverify.js';
import { b64u, unb64u } from '../../../packages/verify/src/jose.js';
import { withProviderHold } from './hold.js';
import { eventGridUrl, validateRouteInput } from './routes.js';
import microsoft from './microsoft.js';
import google from './google.js';
import microsoftWatch from './watch-microsoft.js';
import googleWatch from './watch-google.js';
import { LINK_INSTANCE, LINK_ID_RE, gmailScope, linkTopic } from './watch-google-gmail.js';
import { DAY, MINUTE } from '../../utils/time.js';

export const WATCHES = Object.freeze({ microsoft: microsoftWatch, google: googleWatch });
const ADAPTERS = Object.freeze({ microsoft, google });
export const WATCH_PERIOD_MS = 30 * DAY;
const RETRY_MS = 15 * MINUTE;
const MAX_ITEMS = 100;

/** SHA-256 hex of a delivery secret; only the digest is stored. */
export async function secretDigest(secret) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(secret)));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two equal-length hex digests. */
export function sameDigest(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const installRef = id => b64u(new TextEncoder().encode(String(id)));
function installFromRef(ref) {
  try { return new TextDecoder().decode(unb64u(String(ref))); } catch { return null; }
}

/**
 * The public URLs a vendor calls for one installation. A route to an Event Grid partner topic has
 * Graph send notifications and lifecycle notifications there instead.
 */
export function watchUrls(env, providerId, installId, destination) {
  if (destination?.kind === 'event_grid') return { notify: eventGridUrl(destination), lifecycle: eventGridUrl(destination) };
  const base = `${issuerName(env)}/api/v1/${providerId}`;
  const ref = installRef(installId);
  return { notify: `${base}/notifications/${ref}`, lifecycle: `${base}/lifecycle/${ref}`, channels: `${base}/channels/${ref}` };
}

/**
 * `sync` (the route keeps a vendor cursor and lists changes), `fetch` (each call names an item), or
 * `none` (an Event Grid route: the vendor delivers elsewhere, DBA only renews).
 */
export const watchMode = route => route.destination?.kind === 'event_grid' ? 'none'
  : (!route.watch.sync_unavailable && WATCHES[route.provider]?.mode(route.watch.source)) || 'fetch';

const nextRenewal = (now, expiresAt) => now + Math.max(MINUTE, Math.floor((expiresAt - now) * 2 / 3));
const newSecret = () => b64u(crypto.getRandomValues(new Uint8Array(32)));

/**
 * A fresh access token for the route owner, rotating a refresh token Graph replaced.
 * `store` reads and writes the sealed user token (an RPC from the Worker, storage in the DO).
 */
export async function ownerToken(env, adapter, install, permissions, store) {
  const pair = store.getPair ? await store.getPair() : { token: await store.get(), dpop_key: null };
  const token = pair.token;
  assert(token?.refresh_token, `${adapter.id}_invalid_grant`, `No ${adapter.name} user token is stored; reconnect ${adapter.name}`, 401);
  const minted = await adapter.mintUserScopedToken(env, token, permissions, install, pair.dpop_key ?? null);
  if (minted.rotated_refresh_token && minted.rotated_refresh_token !== token.refresh_token) {
    await store.put({ ...token, access_token: minted.access_token, expires_at: minted.expires_at_ms, refresh_token: minted.rotated_refresh_token });
  }
  return minted.access_token;
}

/** Codes from `delegated-token` that stop a link route; a 502 is only a retry. */
const LINK_REFUSALS = new Set(['not_found', 'link_not_live', 'operation_not_allowed', 'mailbox_not_in_link', 'scope_not_delegated', 'delegation_refused']);
const linkRefused = (install, err) => install?.instance === LINK_INSTANCE && LINK_REFUSALS.has(err.code) && err.status !== 502;

/**
 * The token a watch acts with: the owner's user token, or for a workspace link's route a delegated
 * token for its mailbox (DBA's own: never handed out).
 */
export async function watchToken(env, adapter, install, { account, source, permissions }, store) {
  if (install.instance !== LINK_INSTANCE) return ownerToken(env, adapter, install, permissions, store);
  return (await rpc(env.ACCOUNTS, account, 'delegated-token', { id: install.id, user: source.id, scopes: permissions })).access_token;
}

const rpcStore = (env, doId, adapter, install, account) => ({
  getPair: () => rpc(env.PROVIDERS_DO, doId, 'get-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account, include_dpop: Boolean(adapter.usesDpopRefresh) }),
  put: token => rpc(env.PROVIDERS_DO, doId, 'put-user-token', { provider: adapter.id, instance: install.instance, id: install.id, account, token })
});

/** The same store read straight from ProviderDO storage (inside its alarm). */
export function storageStore(env, storage, install, account) {
  const ctx = { provider: install.provider, instance: install.instance, installationId: String(install.id), kind: `utok:${account}` };
  const dpopCtx = { provider: install.provider, instance: install.instance, installationId: String(install.id), account };
  return {
    getPair: async () => {
      const row = await storage.get(`utok:${account}`);
      const token = row?.sealed ? await unsealProviderSecret(env, ctx, row.sealed) : null;
      const keyRow = token ? await storage.get(`dpop:${account}`) : null;
      const dpop_key = keyRow?.sealed ? await unsealProviderDpopKey(env, dpopCtx, keyRow.sealed) : null;
      return { token, dpop_key };
    },
    put: async token => storage.put(`utok:${account}`, { sealed: await sealProviderSecret(env, ctx, token), updated_at: Date.now() })
  };
}

/** `POST /api/v1/<microsoft|google>/routes`: validate, open the vendor subscription, store, charge `trust_change`. */
export async function createWatchRoute(adapter, request, env, auth) {
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} operator app is not enabled yet (flag ${adapter.flag})`, 503);
  requireRecentSignIn(auth, `create a ${adapter.name} event route`);
  const watch = WATCHES[adapter.id];
  const body = await readJson(request, 16 * 1024);
  const clean = validateRouteInput(adapter, body, env, watch.events);
  const parsed = watch.parseSource(body.source);
  const fee = price('trust_change');
  return withProviderHold(env, auth.account, { provider: adapter.id, kind: 'trust_change', amount: fee }, async ({ installations, charge }) => {
    const { install, doId, permissions, source } = parsed.kind === 'mailbox'
      ? await linkHome(env, auth, body, parsed)
      : await installHome(env, adapter, body, parsed, installations);

    const now = Date.now();
    const id = randomId('rte', 16);
    const secret = newSecret();
    const urls = watchUrls(env, adapter.id, install.id, clean.destination);
    const token = await watchToken(env, adapter, install, { account: auth.account, source, permissions }, rpcStore(env, doId, adapter, install, auth.account));
    // A cursor first, so the first change after the subscription opens is not lost; best effort (the
    // first catch-up takes one if this fails, at the cost of that change).
    // null: no cursor can be had (a calendar too large to list), so the route stays thin.
    const cursor = watchMode({ provider: adapter.id, destination: clean.destination, watch: { source } }) === 'sync' ? await watch.initialCursor(env, token, source).catch(() => undefined) : undefined;
    const opened = await watch.create(env, token, { source, events: clean.events, urls, secret, channelId: `${id}-${randomId('c', 8).slice(2)}`, installId: install.id, now });
    const record = {
      ...(cursor ? { cursor } : cursor === null ? { sync_unavailable: true } : {}),
      id: opened.id, ...(opened.resource_id ? { resource_id: opened.resource_id } : {}), ...(opened.pubsub ? { pubsub: true } : {}),
      source, permissions, lifetime_ms: source.lifetime_ms, secret_digest: await secretDigest(secret),
      expires_at: opened.expires_at, renew_at: nextRenewal(now, opened.expires_at), paid_until: null, status: 'live'
    };
    let route;
    try {
      ({ route } = await rpc(env.PROVIDERS_DO, doId, 'route-put', {
        id, provider: adapter.id, instance: install.instance, installation_id: install.id,
        account: auth.account, events: clean.events, filters: {}, destination: clean.destination, secret: clean.secret, watch: record
      }));
    } catch (err) {
      await watch.remove(env, token, record).catch(() => {});
      throw err;
    }
    const charged = await charge(fee, { provider: adapter.id, route_id: id, installation_id: install.id });
    return { ...route, cost_microdollars: charged.charged };
  });
}

/** The sign-in installation a route is made on, with the permissions its source needs. */
async function installHome(env, adapter, body, source, installs) {
  assert(installs.length > 0, `${adapter.id}_not_installed`, `No ${adapter.name} account is connected`, 404);
  const chosen = body.installation_id ? installs.find(i => String(i.id) === String(body.installation_id)) : installs.length === 1 ? installs[0] : null;
  assert(chosen, body.installation_id ? `${adapter.id}_not_installed` : 'installation_required', body.installation_id ? `${adapter.name} installation ${body.installation_id} is not linked` : 'Specify installation_id', body.installation_id ? 404 : 409);
  const doId = providerDoName(adapter.id, chosen.instance, chosen.id);
  const { install } = await rpc(env.PROVIDERS_DO, doId, 'get-install', {});
  assert(install && !install.revoked_at && !install.suspended, `${adapter.id}_not_installed`, `${adapter.name} installation ${chosen.id} is suspended or removed`, 409);
  const permissions = adapter.actionsToPermissions([source.action]);
  const missing = adapter.missingPermissions(install.permissions, permissions);
  assert(missing.length === 0, `${adapter.id}_scope_missing`, `Consent lacks: ${missing.join(', ')}`, 403, { missing, grant_more: `/api/v1/${adapter.id}/install` });
  return { install, doId, permissions, source };
}

/**
 * The workspace link a mailbox route is made on (`link_id`): live, reaching the mailbox, holding a
 * Gmail scope and naming its topic. Its ProviderDO records the service account pushes must come from.
 */
async function linkHome(env, auth, body, source) {
  const linkId = String(body.link_id ?? '');
  assert(LINK_ID_RE.test(linkId), 'invalid_route', 'A mailbox route names the workspace link that reaches it (link_id)');
  const link = await rpc(env.ACCOUNTS, auth.account, 'get-link', { id: linkId });
  assert(link.provider === 'google' && link.kinds.includes('workspace'), 'invalid_route', 'A mailbox route needs a Google workspace link', 409);
  assert(link.status === 'live', 'link_not_live', `This link is ${link.status}; verify it first`, 409);
  const permissions = [gmailScope(link)];
  const withTopic = { ...source, topic: linkTopic(link) };
  const doId = providerDoName('google', LINK_INSTANCE, linkId);
  const install = await rpc(env.PROVIDERS_DO, doId, 'save-install', {
    provider: 'google', instance: LINK_INSTANCE, id: linkId, target: { link: true, push_account: link.target.service_account }, account: auth.account
  });
  return { install, doId, permissions, source: withTopic };
}

/** Remove a deleted route's vendor subscription with the owner's token (best effort). */
export async function removeWatch(env, adapterId, install, account, watch) {
  const adapter = ADAPTERS[adapterId];
  if (!adapter || !watch || watch.status === 'stopped') return;
  const doId = providerDoName(adapterId, install.instance, install.id);
  try {
    const { install: rec } = await rpc(env.PROVIDERS_DO, doId, 'get-install', {});
    // Gmail stops every watch on a mailbox: keep it while another route still uses it.
    if (rec.instance === LINK_INSTANCE) {
      const { items } = await rpc(env.PROVIDERS_DO, doId, 'route-list', {});
      if (items.some(r => r.watch?.status === 'live' && r.watch.source?.id === watch.source?.id)) return;
    }
    const token = await watchToken(env, adapter, rec, { account, ...watch }, rpcStore(env, doId, adapter, rec, account));
    await WATCHES[adapterId].remove(env, token, watch);
  } catch { /* the subscription expires on its own */ }
}

/**
 * Public receipt: Graph notifications and lifecycle notifications, Google channel calls.
 * Answers Graph's validation echo; otherwise queues in the ProviderDO and answers 202 at once.
 */
export async function receiveWatch(adapter, route, request, env) {
  const url = new URL(request.url);
  const validation = url.searchParams.get('validationToken');
  if (validation !== null && adapter.id === 'microsoft') {
    assert(validation.length <= 1024, 'invalid_request', 'validationToken is too long');
    return new Response(validation, { status: 200, headers: { 'Content-Type': 'text/plain' } });
  }
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} operator app is not enabled yet`, 503);
  const installId = installFromRef(route.params.ref);
  assert(installId && installId.length <= 200, 'not_found', 'Unknown installation', 404);
  const watch = WATCHES[adapter.id];
  let items;
  if (adapter.id === 'google') {
    const one = watch.item(request.headers);
    await request.body?.cancel();
    if (!one) return new Response(null, { status: 200 });
    items = [one];
  } else {
    let payload;
    try { payload = JSON.parse(await readText(request, 512 * 1024)); } catch { assert(false, 'invalid_json', 'Notification body is not valid JSON'); }
    const list = Array.isArray(payload?.value) ? payload.value.slice(0, MAX_ITEMS) : [];
    items = await Promise.all(list.map(n => watch.item(n, { lifecycle: route.handler === 'provider-watch-lifecycle' })));
  }
  const doId = providerDoName(adapter.id, adapter.defaultInstance, installId);
  const result = await rpc(env.PROVIDERS_DO, doId, 'watch-receive', { items });
  // Graph treats 202 as accepted; refusing every item answers 403 so a forged sender learns nothing more.
  return new Response(null, { status: items.length && result.accepted === 0 ? 403 : 202 });
}

/** Lifecycle notification effects on the stored watch (inside the ProviderDO transaction). */
export function applyLifecycle(watch, event, now) {
  if (event === 'reauthorizationRequired') return { ...watch, renew_at: now };
  if (event === 'subscriptionRemoved') return { ...watch, recreate: true, renew_at: now };
  return watch;
}

/**
 * Renew, recreate or stop due watches (from `ProviderDO.alarm()`); returns the next wake time.
 * Each renewal is one alarm step: refresh the owner's token, call the vendor, rewrite the route.
 */
export async function renewWatches(env, storage, now) {
  let next = null;
  const install = await storage.get('install');
  for (const [key, route] of await storage.list({ prefix: 'route:', limit: 25 })) {
    const w = route.watch;
    if (!w || w.status !== 'live') continue;
    if (w.renew_at > now) { next = Math.min(next ?? Infinity, w.renew_at); continue; }
    const adapter = ADAPTERS[route.provider];
    if (!adapter || !flagEnabled(env, adapter.flag)) continue;
    const updated = await renewOne(env, storage, install, route, adapter, now);
    // The vendor calls above await: keep a deletion, and a catch-up mark or cursor written meanwhile.
    const fresh = await storage.get(key);
    if (!fresh) continue;
    const due = Math.max(fresh.watch?.sync_due ?? 0, updated.watch.sync_due ?? 0);
    const { sync_due: _d, cursor: _c, ...rest } = updated.watch;
    await storage.put(key, { ...updated, watch: { ...rest, ...(due ? { sync_due: due } : {}), ...(fresh.watch?.cursor ? { cursor: fresh.watch.cursor } : {}) } });
    if (updated.watch.status === 'live') next = Math.min(next ?? Infinity, updated.watch.renew_at);
  }
  return next;
}

async function renewOne(env, storage, install, route, adapter, now) {
  const w = route.watch;
  const stop = reason => ({ ...route, watch: { ...w, status: 'stopped', stopped_reason: reason, stopped_at: now } });
  if (!install || install.revoked_at || install.suspended) return stop(`${adapter.id}_not_installed`);
  let paidUntil = w.paid_until;
  if (!paidUntil || paidUntil <= now) {
    try {
      await rpc(env.ACCOUNTS, route.account, 'provider-charge', {
        id: `pwatch-${route.id}-${Math.floor(now / WATCH_PERIOD_MS)}`, kind: 'provider_watch', amount: price('provider_watch'),
        detail: { provider: route.provider, route_id: route.id }
      });
      paidUntil = now + WATCH_PERIOD_MS;
    } catch (err) {
      if (err.status === 402) return stop('insufficient_balance');
      return { ...route, watch: { ...w, renew_at: now + RETRY_MS } };
    }
  }
  const watch = WATCHES[route.provider];
  const urls = watchUrls(env, route.provider, route.installation_id, route.destination);
  const secret = newSecret();
  const channelId = `${route.id}-${randomId('c', 8).slice(2)}`;
  try {
    const token = await watchToken(env, adapter, install, { account: route.account, ...w }, storageStore(env, storage, install, route.account));
    // A Pub/Sub source made again (a suspended Workspace Events subscription) drops the old one first.
    if (w.recreate && w.pubsub) await watch.remove(env, token, w).catch(() => {});
    const opened = w.recreate
      ? await watch.create(env, token, { source: w.source, events: route.events, urls, secret, channelId, installId: route.installation_id, now })
      : await watch.renew(env, token, w, { urls, secret, channelId, now, events: route.events, installId: route.installation_id }).catch(async err => {
        if (err.code !== `${route.provider}_watch_gone`) throw err;
        return watch.create(env, token, { source: w.source, events: route.events, urls, secret, channelId, installId: route.installation_id, now });
      });
    const { recreate: _r, last_error: _e, ...rest } = w;
    return {
      ...route,
      watch: {
        ...rest, id: opened.id, ...(opened.resource_id ? { resource_id: opened.resource_id } : {}),
        secret_digest: opened.rotated ? await secretDigest(secret) : w.secret_digest,
        expires_at: opened.expires_at, renew_at: nextRenewal(now, opened.expires_at), paid_until: paidUntil, renewed_at: now,
        // A new subscription may have missed changes in between (and Gmail drops some): catch up from the cursor.
        ...((opened.id !== w.id || opened.catch_up) && watchMode(route) === 'sync' ? { sync_due: now } : {})
      }
    };
  } catch (err) {
    if (err.code === `${route.provider}_invalid_grant`) return stop('needs_reauthorization');
    if (linkRefused(install, err)) return stop(err.code);
    // Transient: try again soon, but never past the subscription's own expiry.
    const retry = Math.min(now + RETRY_MS, Math.max(now + MINUTE, w.expires_at - MINUTE));
    return { ...route, watch: { ...w, paid_until: paidUntil, renew_at: retry, last_error: String(err.code || 'error').slice(0, 64) } };
  }
}
