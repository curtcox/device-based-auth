/**
 * Shared operator-app data-platform Durable Object (`ProviderDO`, task B17 VX3).
 *
 * One instance per `<provider>:<instance>:<installation_or_tenant_id>` (e.g.
 * `github:github.com:12345678`, later `microsoft:global:<tid>`, `google:global:<acct>`).
 * Holds:
 * - Installation / consent record (target by immutable id, permissions, repositories by id,
 *   account kind, suspended/revoked state, linked DBA accounts)
 * - AES-256-GCM sealed per-account user tokens (never returned or logged)
 * - Sealed handed-out installation tokens indexed for early revocation when a DBA credential
 *   is revoked or the installation is uninstalled, pruned by alarm at expiry
 * - Rate-limit / `Retry-After` backoff window and a bounded ETag cache for conditional GETs
 * - A directory membership sync (`dir:*`, directory-sync.js: on a Google workspace or Azure graph
 *   link's instance, or GitHub's daily reconcile on an organisation installation's)
 */
import { assert, errorResponse } from '../utils/errors.js';
import { randomId } from '../utils/ids.js';
import { sealProviderSecret, unsealProviderSecret, sealProviderDpopKey, unsealProviderDpopKey } from '../services/sealing.js';
import { deliverRouteOutbox, refMatches } from '../providers/platform/routes.js';
import { renewWatches, applyLifecycle, secretDigest, sameDigest, watchMode } from '../providers/platform/watches.js';
import { syncWatchWork } from '../providers/platform/watch-sync.js';
import { directoryOps, syncDirectory } from '../providers/platform/directory-sync.js';
import { googleDirectoryAdapter } from '../providers/platform/directory-google.js';
import { entraDirectoryAdapter } from '../providers/platform/directory-entra.js';
import { githubDirectoryAdapter } from '../providers/platform/directory-github.js';
import { MAX_EVENT_QUEUE, queueEvent, queuedCount, seenDelivery } from '../providers/platform/route-queue.js';
import { DAY, HOUR, MINUTE } from '../utils/time.js';

export const MAX_ETAG_ENTRIES = 50;
const MAX_ETAG_BYTES = 32 * 1024;
const MAX_HANDED_TOKENS = 200;
const MAX_ROUTES = 20;
const ETAG_TTL_MS = HOUR;
const DEDUP_TTL_MS = DAY;
const DIRECTORY_ADAPTERS = Object.freeze({ google: googleDirectoryAdapter, microsoft: entraDirectoryAdapter, github: githubDirectoryAdapter });

/** A route as its owner sees it: no sealed webhook secret, no watch secret digest or vendor cursor. */
function publicRoute(row) {
  const { secret_sealed: _s, watch, ...pub } = row;
  if (!watch) return pub;
  const { secret_digest: _d, permissions: _p, lifetime_ms: _l, cursor: _c, ...shown } = watch;
  return { ...pub, watch: shown };
}

/** Canonical Durable Object name for one provider installation/tenant. */
export const providerDoName = (provider, instance, id) => `${provider}:${instance}:${id}`;

/** The live routes an item is for. A Gmail push names its mailbox, which every route watching it shares; others name their watch. */
const watchedBy = (routes, item) => item?.mailbox
  ? routes.filter(r => r.watch.source?.kind === 'mailbox' && r.watch.source.id === item.mailbox)
  : [routes.find(r => r.watch.id === item?.watch_id)];

/**
 * Does the item prove it comes from this route's watch? A Pub/Sub watch is proven by Google's
 * signed push token (checked by the Worker), any other by its secret; neither kind of item is ever
 * accepted for the other kind of watch.
 */
const provesWatch = (item, digest, route) => route.watch.pubsub ? item.pubsub === true : !item?.pubsub && sameDigest(digest, route.watch.secret_digest);

export class ProviderDO {
  constructor(ctx, env) { this.ctx = ctx; this.storage = ctx.storage; this.env = env; }

  async scheduleWake(tx, at) {
    const current = await tx.getAlarm();
    if (current === null || at < current) await tx.setAlarm(at);
  }

  async fetch(request) {
    try {
      const args = await request.json();
      const now = args.now ?? Date.now();
      const handler = this[`op_${args.op.replaceAll('-', '_')}`];
      assert(typeof handler === 'function', 'unknown_operation', 'Unknown provider operation', 500);
      return Response.json(await handler.call(this, args, now));
    } catch (error) {
      return errorResponse(error);
    }
  }

  /** Create or update an installation / consent record and link a DBA account to it. */
  async op_save_install({ provider, instance, id, target, account_kind, permissions, repositories, account, suspended = false }, now) {
    return this.storage.transaction(async tx => {
      const existing = await tx.get('install');
      const accounts = new Set(existing?.accounts || []);
      if (account) accounts.add(account);
      const repoMap = { ...(existing?.repositories || {}) };
      if (Array.isArray(repositories)) {
        for (const k of Object.keys(repoMap)) delete repoMap[k];
        for (const r of repositories) repoMap[String(r.id)] = { id: String(r.id), full_name: String(r.full_name || ''), private: Boolean(r.private), owner_id: r.owner_id ? String(r.owner_id) : undefined };
      }
      const record = {
        id: String(id),
        provider,
        instance,
        target: target ?? existing?.target ?? null,
        account_kind: account_kind ?? existing?.account_kind ?? 'user',
        permissions: permissions ?? existing?.permissions ?? {},
        repositories: repoMap,
        suspended: Boolean(suspended),
        revoked_at: null,
        accounts: [...accounts],
        created_at: existing?.created_at ?? now,
        updated_at: now
      };
      await tx.put('install', record);
      return record;
    });
  }

  /** Read the installation record, any active throttle window, and optionally one ETag cache entry. */
  async op_get_install({ etag_key } = {}, now) {
    const install = await this.storage.get('install');
    if (!install) return { install: null, throttle: null, etag: null };
    const throttle = await this.storage.get('throttle');
    const activeThrottle = throttle && throttle.until > now ? throttle : null;
    let etag = null;
    if (etag_key) {
      const entry = await this.storage.get(`etag:${etag_key}`);
      if (entry && entry.expires_at > now) etag = entry;
    }
    return { install, throttle: activeThrottle, etag };
  }

  /** Unlink a DBA account from this installation and drop its sealed user token and DPoP key. */
  async op_unlink_account({ account }, now) {
    return this.storage.transaction(async tx => {
      const install = await tx.get('install');
      await tx.delete(`utok:${account}`);
      await tx.delete(`dpop:${account}`);
      if (!install) return { unlinked: false };
      const accounts = (install.accounts || []).filter(a => a !== account);
      const updated = { ...install, accounts, updated_at: now };
      await tx.put('install', updated);
      return { unlinked: true, remaining_accounts: accounts.length };
    });
  }

  /** Apply repository additions/removals from a vendor webhook (by immutable id). */
  async op_update_repos({ added = [], removed = [] }, now) {
    return this.storage.transaction(async tx => {
      const install = await tx.get('install');
      if (!install) return { updated: false };
      const repos = { ...(install.repositories || {}) };
      for (const r of removed) delete repos[String(r.id)];
      for (const r of added) repos[String(r.id)] = { id: String(r.id), full_name: String(r.full_name || ''), private: Boolean(r.private), owner_id: r.owner_id ? String(r.owner_id) : undefined };
      const updated = { ...install, repositories: repos, updated_at: now };
      await tx.put('install', updated);
      return { updated: true, count: Object.keys(repos).length };
    });
  }

  /** Mark an installation suspended, unsuspended or deleted/revoked (webhook or disconnect). */
  async op_set_status({ action }, now) {
    return this.storage.transaction(async tx => {
      const install = await tx.get('install');
      if (!install) return { found: false, accounts: [] };
      const next = { ...install, updated_at: now };
      if (action === 'suspend') next.suspended = true;
      else if (action === 'unsuspend') next.suspended = false;
      else if (action === 'deleted' || action === 'revoked') {
        next.revoked_at = now;
        next.suspended = true;
      }
      await tx.put('install', next);
      return { found: true, accounts: next.accounts || [], install: next };
    });
  }

  /** Seal and store a user-to-server token pair for one DBA account (never returned raw). */
  async op_put_user_token({ provider, instance, id, account, token, dpop_key }, now) {
    const sealed = await sealProviderSecret(this.env, { provider, instance, installationId: String(id), kind: `utok:${account}` }, token);
    await this.storage.put(`utok:${account}`, { sealed, updated_at: now });
    if (dpop_key) {
      const sealedKey = await sealProviderDpopKey(this.env, { provider, instance, installationId: String(id), account }, dpop_key);
      await this.storage.put(`dpop:${account}`, { sealed: sealedKey, updated_at: now });
    }
    return { stored: true };
  }

  /** Unseal a stored user-to-server token pair (and optionally its separate DPoP key) for server use only. */
  async op_get_user_token({ provider, instance, id, account, include_dpop = false }) {
    const row = await this.storage.get(`utok:${account}`);
    if (!row?.sealed) return { token: null, dpop_key: null };
    const token = await unsealProviderSecret(this.env, { provider, instance, installationId: String(id), kind: `utok:${account}` }, row.sealed);
    let dpop_key = null;
    if (include_dpop) {
      const keyRow = await this.storage.get(`dpop:${account}`);
      if (keyRow?.sealed) dpop_key = await unsealProviderDpopKey(this.env, { provider, instance, installationId: String(id), account }, keyRow.sealed);
    }
    return { token, dpop_key };
  }

  /** Delete one account's stored user token and any bound DPoP key (revocation or invalid_grant). */
  async op_delete_user_token({ account }) {
    await this.storage.delete(`utok:${account}`);
    await this.storage.delete(`dpop:${account}`);
    return { deleted: true };
  }

  /**
   * Record a handed-out vendor installation token (sealed) so revoking the DBA credential can
   * revoke the vendor token early (`DELETE /installation/token`). Pruned by alarm at expiry.
   */
  async op_record_handed_token({ provider, instance, id, cid, account, token, expires_at }, now) {
    const hid = randomId('htk');
    const sealed = await sealProviderSecret(this.env, { provider, instance, installationId: String(id), kind: `htok:${hid}` }, { token });
    await this.storage.transaction(async tx => {
      // Opportunistically drop up to 5 expired rows to stay bounded.
      const existing = await tx.list({ prefix: 'htok:', limit: MAX_HANDED_TOKENS });
      let dropped = 0;
      for (const [key, row] of existing) {
        if (row.expires_at <= now && dropped < 5) { await tx.delete(key); dropped++; }
      }
      await tx.put(`htok:${hid}`, { id: hid, cid: cid || null, account, expires_at, sealed, created_at: now });
      await this.scheduleWake(tx, Math.max(expires_at, now + MINUTE));
    });
    return { id: hid };
  }

  /**
   * Pop and unseal live handed-out tokens matching `cid` (or all live tokens when `cid` is omitted),
   * so the caller can revoke them at the vendor.
   */
  async op_take_handed_tokens({ provider, instance, id, cid, account }, now) {
    const rows = [...(await this.storage.list({ prefix: 'htok:', limit: MAX_HANDED_TOKENS })).entries()];
    const matched = [];
    for (const [key, row] of rows) {
      if (row.expires_at <= now) { await this.storage.delete(key); continue; }
      if (cid && row.cid !== cid) continue;
      if (account && row.account !== account) continue;
      await this.storage.delete(key);
      try {
        const plain = await unsealProviderSecret(this.env, { provider, instance, installationId: String(id), kind: `htok:${row.id}` }, row.sealed);
        matched.push({ id: row.id, cid: row.cid, account: row.account, token: plain.token });
      } catch { /* unsealing error after key removal: token already dropped */ }
    }
    return { tokens: matched };
  }

  /** Record a vendor rate-limit / Retry-After backoff window. */
  async op_throttle_set({ until, reset_at, reason }, now) {
    if (until <= now) { await this.storage.delete('throttle'); return { throttled: false }; }
    await this.storage.put('throttle', { until, reset_at: reset_at ?? until, reason: reason || 'rate_limited', set_at: now });
    return { throttled: true, until };
  }

  /** Read a cached ETag entry for a GET request key. */
  async op_etag_get({ key }, now) {
    const row = await this.storage.get(`etag:${key}`);
    if (!row || row.expires_at <= now) return { hit: null };
    return { hit: row };
  }

  /** Store a bounded ETag cache entry (drops oldest when full). */
  async op_etag_put({ key, etag, status, content_type, body }, now) {
    if (typeof body !== 'string' || body.length > MAX_ETAG_BYTES) return { stored: false };
    await this.storage.transaction(async tx => {
      const all = [...(await tx.list({ prefix: 'etag:' })).entries()];
      if (all.length >= MAX_ETAG_ENTRIES && !all.some(([k]) => k === `etag:${key}`)) {
        all.sort((a, b) => (a[1].stored_at ?? 0) - (b[1].stored_at ?? 0));
        await tx.delete(all[0][0]);
      }
      const expiresAt = now + ETAG_TTL_MS;
      await tx.put(`etag:${key}`, { etag, status, content_type, body, stored_at: now, expires_at: expiresAt });
      await this.scheduleWake(tx, expiresAt);
    });
    return { stored: true };
  }

  /** Store or replace a VX4(a) event route on this installation (sealing any webhook secret). */
  async op_route_put({ id, provider, instance, installation_id, account, events, filters, destination, secret, watch }, now) {
    const secretSealed = secret
      ? await sealProviderSecret(this.env, { provider, instance, installationId: String(installation_id), kind: `route:${id}` }, { secret })
      : null;
    const record = await this.storage.transaction(async tx => {
      const existing = await tx.list({ prefix: 'route:', limit: MAX_ROUTES + 1 });
      assert(existing.size < MAX_ROUTES || existing.has(`route:${id}`), 'route_limit', `At most ${MAX_ROUTES} event routes per installation`, 409);
      const row = {
        id, provider, instance, installation_id: String(installation_id), account,
        events, filters: filters || {}, destination,
        ...(secretSealed ? { secret_sealed: secretSealed } : {}),
        ...(watch ? { watch } : {}),
        created_at: now
      };
      await tx.put(`route:${id}`, row);
      if (watch) await this.scheduleWake(tx, watch.renew_at);
      return row;
    });
    return { route: publicRoute(record) };
  }

  /** List VX4(a) event routes owned by one account (never returning sealed secrets). */
  async op_route_list({ account }) {
    const items = [];
    for (const row of (await this.storage.list({ prefix: 'route:', limit: MAX_ROUTES })).values()) {
      if (account && row.account !== account) continue;
      items.push(publicRoute(row));
    }
    return { items };
  }

  /**
   * The index row of one Workspace Events subscription (instance `google:subscriptions:<id>`):
   * `install` a string sets it, null deletes it, absent reads it.
   */
  async op_subscription_index({ install }, now) {
    if (typeof install === 'string') { await this.storage.put('subscription', { install, at: now }); return { install }; }
    if (install === null) { await this.storage.delete('subscription'); return { install: null }; }
    return { install: (await this.storage.get('subscription'))?.install ?? null };
  }

  /** Delete one VX4(a) event route owned by `account`. */
  /** A workspace link's Google Directory sync (G6): save, read (its owner only) and stop. */
  async op_directory_put(args, now) { return directoryOps.put(this.storage, at => this.scheduleWake(this.storage, at), args, now); }
  async op_directory_get(args) { return directoryOps.get(this.storage, args); }
  async op_directory_stop(args, now) { return directoryOps.stop(this.storage, at => this.scheduleWake(this.storage, at), args, now); }

  async op_route_delete({ id, account }) {
    const row = await this.storage.get(`route:${id}`);
    if (!row || (account && row.account !== account)) return { deleted: false };
    await this.storage.delete(`route:${id}`);
    return { deleted: true, id, watch: row.watch ?? null };
  }

  /**
   * Graph notifications or Google channel calls for watch routes: each item must name a live
   * route's subscription (a Gmail push: its mailbox) and present its secret. Lifecycle items adjust the watch (renewal is the
   * alarm's). A route whose source has a change cursor (Graph delta, Calendar sync token) is only
   * marked due for catch-up: the alarm lists what changed. Other change items, and `missed` on
   * routes without a cursor, are queued with a request to fetch the item first (watch-sync.js).
   */
  async op_watch_receive({ items = [] }, now) {
    const digests = await Promise.all(items.map(i => i?.secret ? secretDigest(i.secret) : null));
    return this.storage.transaction(async tx => {
      const routes = [...(await tx.list({ prefix: 'route:', limit: MAX_ROUTES })).values()].filter(r => r.watch?.status === 'live');
      let accepted = 0; let queued = 0; let wake = null;
      for (const [n, item] of items.entries()) {
        for (const route of watchedBy(routes, item)) {
          if (!route || watchMode(route) === 'none' || !provesWatch(item, digests[n], route)) continue;
          accepted++;
          const { at = null, event = false } = await this.receiveWatchItem(tx, route, item, now);
          if (event) queued++;
          if (at !== null) wake = Math.min(wake ?? Infinity, at);
        }
      }
      if (wake !== null) await this.scheduleWake(tx, wake);
      return { accepted, queued };
    });
  }

  /**
   * One proven item for one route: adjust the watch, mark the route for catch-up, or queue the
   * event. Returns when the alarm should act on it (`at`) and whether an `event` was queued.
   */
  async receiveWatchItem(tx, route, item, now) {
    if (item.lifecycle && item.lifecycle !== 'missed') {
      route.watch = applyLifecycle(route.watch, item.lifecycle, now);
      await tx.put(`route:${route.id}`, route);
      return { at: route.watch.renew_at };
    }
    if (watchMode(route) === 'sync') {
      // Many notifications for one change coalesce into one catch-up; a new mark restarts it.
      route.watch = { ...route.watch, sync_due: Math.max(now, (route.watch.sync_due ?? 0) + 1) };
      await tx.put(`route:${route.id}`, route);
      return { at: now + 50 };
    }
    if (!item.lifecycle && !route.events.includes('*') && !route.events.includes(item.vendor_event)) return {};
    if (await seenDelivery(tx, item.delivery_id, now)) return {};
    if (await queuedCount(tx) >= MAX_EVENT_QUEUE) return {};
    await queueEvent(tx, route, { type: `${route.provider}.event`, vendor_event: item.vendor_event, data: { ...item.data, installation_id: route.installation_id, route_id: route.id }, fetch: item.fetch }, now);
    return { at: now + 50, event: true };
  }

  /**
   * Dedupe one vendor webhook delivery id, match active routes, and enqueue trimmed events for
   * async alarm delivery (VX4(a)).
   */
  async op_route_enqueue({ delivery_id, event_type, vendor_event, repo_id, ref, trimmed_data }, now) {
    return this.storage.transaction(async tx => {
      if (await seenDelivery(tx, delivery_id, now)) return { deduped: true, queued: 0 };
      const routes = [...(await tx.list({ prefix: 'route:', limit: MAX_ROUTES })).values()].filter(r => !r.watch);
      const pendingCount = await queuedCount(tx);
      let queued = 0;
      for (const route of routes) {
        if (pendingCount + queued >= MAX_EVENT_QUEUE) break;
        if (!route.events.includes('*') && !route.events.includes(vendor_event)) continue;
        if (route.filters?.repository_ids?.length && (!repo_id || !route.filters.repository_ids.includes(String(repo_id)))) continue;
        if (route.filters?.refs?.length && (!ref || !route.filters.refs.some(p => refMatches(p, ref)))) continue;
        await queueEvent(tx, route, { type: event_type, vendor_event, data: trimmed_data }, now);
        queued++;
      }
      if (queued > 0) await this.scheduleWake(tx, now + 50);
      else if (delivery_id) await this.scheduleWake(tx, now + DEDUP_TTL_MS);
      return { deduped: false, queued };
    });
  }

  async alarm() {
    const now = Date.now();
    // Watch work first (fetch changed items, catch up from cursors), so this alarm delivers it.
    let next = await syncWatchWork(this.env, this.storage, now);
    const outbox = await deliverRouteOutbox(this.env, this.storage, now);
    if (outbox !== null) next = Math.min(next ?? Infinity, outbox);
    const renewal = await renewWatches(this.env, this.storage, now);
    if (renewal !== null) next = Math.min(next ?? Infinity, renewal);
    const directory = await syncDirectory(this.env, this.storage, now, DIRECTORY_ADAPTERS);
    if (directory !== null) next = Math.min(next ?? Infinity, directory);
    for (const prefix of ['htok:', 'etag:', 'dedup:']) {
      for (const [key, row] of await this.storage.list({ prefix, limit: 250 })) {
        if ((row.expires_at ?? 0) <= now) await this.storage.delete(key);
        else next = Math.min(next ?? Infinity, row.expires_at);
      }
    }
    const throttle = await this.storage.get('throttle');
    if (throttle && throttle.until <= now) await this.storage.delete('throttle');
    if (next !== null) await this.storage.setAlarm(Math.max(next, now + 50));
  }
}
