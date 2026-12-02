/**
 * Shared operator-app data-platform Durable Object (`ProviderDO`, STATUS B17 VX3).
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
 */
import { assert, errorResponse } from '../utils/errors.js';
import { randomId } from '../utils/ids.js';
import { sealProviderSecret, unsealProviderSecret } from '../services/sealing.js';

export const MAX_ETAG_ENTRIES = 50;
export const MAX_ETAG_BYTES = 32 * 1024;
export const MAX_HANDED_TOKENS = 200;
const ETAG_TTL_MS = 3600_000;

/** Canonical Durable Object name for one provider installation/tenant. */
export const providerDoName = (provider, instance, id) => `${provider}:${instance}:${id}`;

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

  /** Unlink a DBA account from this installation and drop its sealed user token. */
  async op_unlink_account({ account }, now) {
    return this.storage.transaction(async tx => {
      const install = await tx.get('install');
      await tx.delete(`utok:${account}`);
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
  async op_put_user_token({ provider, instance, id, account, token }, now) {
    const sealed = await sealProviderSecret(this.env, { provider, instance, installationId: String(id), kind: `utok:${account}` }, token);
    await this.storage.put(`utok:${account}`, { sealed, updated_at: now });
    return { stored: true };
  }

  /** Unseal a stored user-to-server token pair for internal server use only. */
  async op_get_user_token({ provider, instance, id, account }) {
    const row = await this.storage.get(`utok:${account}`);
    if (!row?.sealed) return { token: null };
    const token = await unsealProviderSecret(this.env, { provider, instance, installationId: String(id), kind: `utok:${account}` }, row.sealed);
    return { token };
  }

  /** Delete one account's stored user token (revocation or invalid_grant). */
  async op_delete_user_token({ account }) {
    await this.storage.delete(`utok:${account}`);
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
      await this.scheduleWake(tx, Math.max(expires_at, now + 60_000));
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

  async alarm() {
    const now = Date.now();
    let next = null;
    for (const prefix of ['htok:', 'etag:']) {
      for (const [key, row] of await this.storage.list({ prefix, limit: 250 })) {
        if ((row.expires_at ?? 0) <= now) await this.storage.delete(key);
        else next = Math.min(next ?? Infinity, row.expires_at);
      }
    }
    const throttle = await this.storage.get('throttle');
    if (throttle && throttle.until <= now) await this.storage.delete('throttle');
    if (next !== null) await this.storage.setAlarm(Math.max(next, now + 60_000));
  }
}
