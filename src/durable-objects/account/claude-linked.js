import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { scheduleCompaction } from './shared.js';
import { requireCredentialBudget } from './links.js';
import {
  LINKED_BILLING_CHECK_INTERVAL_MS, LINKED_BILLING_DISCLOSURE, LINKED_BILLING_STATE_MS,
  checkLinkedBillingConnection, linkedBillingOffered
} from '../../services/claude-linked-billing.js';
import { HOUR } from '../../utils/time.js';

const RECORD_KEY = 'clink';
const STATE_PREFIX = 'clinkstate:';
const monthOf = now => new Date(now).toISOString().slice(0, 7);

function monthSpend(row, now) {
  const month = monthOf(now);
  if (row?.month !== month) return { month, microdollars: 0, calls: 0 };
  return { month, microdollars: row.microdollars, calls: row.calls };
}

function visibleLinked(record, settings, now) {
  if (!record) {
    return {
      connected: false,
      status: 'not_connected',
      require_zdr: Boolean(settings.require_zdr),
      user_profile_id: null,
      connection_id: null,
      organization_id: null,
      linked_at: null,
      checked_at: null,
      last_error: null,
      spend_month: monthSpend(null, now),
      disclosure: LINKED_BILLING_DISCLOSURE
    };
  }
  return {
    connected: true,
    status: record.status,
    require_zdr: Boolean(settings.require_zdr),
    user_profile_id: record.user_profile_id,
    connection_id: record.connection_id,
    organization_id: record.organization_id ?? null,
    linked_at: record.linked_at,
    checked_at: record.checked_at ?? null,
    last_error: record.last_error ?? null,
    spend_month: monthSpend(record.spend_month, now),
    disclosure: LINKED_BILLING_DISCLOSURE
  };
}

/**
 * Anthropic Linked billing state on one account (task B17 VX10, B13 AN7). Mixed into AccountDO.
 * Stores the user profile id (`uprof_`), connection id (`ocon_`), sealed refresh token, health
 * state, and monthly broker-fee spend. Daily health checks run from `AccountDO.alarm()`.
 */
export class AccountClaudeLinked {
  /** Read this account's Linked billing status (never returns the sealed refresh token). */
  async op_claude_linked_get(_args, now) {
    return this.tx(async tx => {
      const [record, settings] = await Promise.all([tx.get(RECORD_KEY), this.settings(tx)]);
      return visibleLinked(record, settings, now);
    });
  }

  /** Save a 10-minute one-time PAR state bound to this account; refuses if require_zdr is on. */
  async op_claude_linked_start({ state, verifier, redirect_uri, user_profile_id }, now) {
    return this.tx(async tx => {
      const settings = await this.settings(tx);
      assert(!settings.require_zdr, 'zdr_requires_link', 'This account requires ZDR/HIPAA; Linked billing runs in devicebasedauth.org\'s Anthropic organization. Create an Anthropic workload link instead.', 409);
      const expires_at = now + LINKED_BILLING_STATE_MS;
      await tx.put(`${STATE_PREFIX}${state}`, { verifier, redirect_uri, user_profile_id, created_at: now, expires_at });
      await this.scheduleWake(tx, expires_at);
      return { ok: true, expires_at };
    });
  }

  /** Take a one-time pending PAR state (deleted on first use). */
  async op_claude_linked_take_state({ state }, now) {
    return this.tx(async tx => {
      const pending = await tx.get(`${STATE_PREFIX}${state}`);
      assert(pending && pending.expires_at > now, 'invalid_state', 'This Linked billing sign-in expired or was already used; start again', 400);
      await tx.delete(`${STATE_PREFIX}${state}`);
      return pending;
    });
  }

  /** Complete linking: charge `trust_change`, store sealed refresh token, schedule daily check. */
  async op_claude_linked_finish({ user_profile_id, connection_id, organization_id, sealed_refresh_token, price }, now) {
    return this.tx(async tx => {
      const settings = await this.settings(tx);
      assert(!settings.require_zdr, 'zdr_requires_link', 'This account requires ZDR/HIPAA; Linked billing cannot be enabled.', 409);
      const existing = await tx.get(RECORD_KEY);
      const paid = await charge(tx, { id: `clink-${connection_id}-${now}`, kind: 'trust_change', amount: price, detail: { provider: 'anthropic', connection_id } }, now);
      const record = {
        user_profile_id,
        connection_id,
        organization_id: organization_id ?? null,
        sealed_refresh_token,
        status: 'live',
        linked_at: now,
        checked_at: now,
        last_error: null,
        spend_month: monthSpend(existing?.spend_month, now)
      };
      await tx.put(RECORD_KEY, record);
      await this.audit(tx, now, 'claude_linked.connected', { connection_id, organization_id: record.organization_id });
      await scheduleCompaction(tx, now);
      await this.scheduleWake(tx, now + LINKED_BILLING_CHECK_INTERVAL_MS);
      return { ...visibleLinked(record, settings, now), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
    });
  }

  /**
   * Preflight and charge `broker_fee` for one Linked billing Claude call. Refuses if `require_zdr`
   * is on, or if not connected. When the connection is `needs_attention`, returns `needs_recheck`
   * without charging so the caller can verify it once before refusing.
   */
  async op_claude_linked_charge({ price, credential_cap }, now) {
    return this.tx(async tx => {
      const [record, settings] = await Promise.all([tx.get(RECORD_KEY), this.settings(tx)]);
      assert(!settings.require_zdr, 'zdr_requires_link', 'Linked billing is disabled because Require ZDR/HIPAA is turned on for this account; use an Anthropic workload link instead.', 409);
      assert(record, 'no_payer', 'No Claude Linked billing connection on this account. Connect your Claude organization on the Sites page, or pay through a provider link.', 402, { payers_tried: ['linked'] });
      if (record.status !== 'live') {
        return { needs_recheck: true, user_profile_id: record.user_profile_id, connection_id: record.connection_id, status: record.status };
      }
      let cred = null;
      let spentBefore = 0;
      if (credential_cap) {
        cred = await tx.get(`cred:${credential_cap.cid}`);
        spentBefore = requireCredentialBudget(cred, credential_cap, price, now);
      }
      const paid = await charge(tx, { kind: 'broker_fee', amount: price, aggregate: true }, now);
      const spend = monthSpend(record.spend_month, now);
      const next = { ...record, spend_month: { month: spend.month, microdollars: spend.microdollars + paid.charged, calls: spend.calls + 1 } };
      await tx.put(RECORD_KEY, next);
      if (cred) {
        await tx.put(`cred:${credential_cap.cid}`, { ...cred, broker_spend: { month: monthOf(now), microdollars: spentBefore + paid.charged } });
      }
      return {
        user_profile_id: next.user_profile_id,
        connection_id: next.connection_id,
        organization_id: next.organization_id,
        cost_microdollars: paid.charged,
        balance_microdollars: paid.balance_microdollars
      };
    });
  }

  /**
   * Record a health-check or broker-error transition for Linked billing. Stages an
   * `anthropic.link_failed` or `anthropic.link_limited` J7 site event on transitions into
   * `needs_attention` (or spend-cap refusal).
   */
  async op_claude_linked_result({ status, code, message, event_kind = 'link_failed' }, now) {
    return this.tx(async tx => {
      const [record, settings] = await Promise.all([tx.get(RECORD_KEY), this.settings(tx)]);
      if (!record) return { connected: false };
      if (status === 'live') {
        const next = { ...record, status: 'live', checked_at: now, last_error: null };
        await tx.put(RECORD_KEY, next);
        await this.scheduleWake(tx, now + LINKED_BILLING_CHECK_INTERVAL_MS);
        return visibleLinked(next, settings, now);
      }
      const wasLive = record.status === 'live';
      const next = { ...record, status: 'needs_attention', checked_at: now, last_error: { code: code || 'billing_failed', message: String(message || 'Linked billing needs attention').slice(0, 200), at: now } };
      await tx.put(RECORD_KEY, next);
      await this.audit(tx, now, 'claude_linked.needs_attention', { connection_id: record.connection_id, code: next.last_error.code });
      let event = null;
      if (wasLive || event_kind === 'link_limited') {
        event = await this.queueLinkEvent(tx, { id: record.connection_id, provider: 'anthropic' }, event_kind, {
          status: 'needs_attention', reason: next.last_error.code, kind: 'linked_billing'
        }, now);
      }
      return {
        ...visibleLinked(next, settings, now),
        ...(event ? { event_cost_microdollars: event.cost_microdollars, balance_microdollars: event.balance_microdollars } : {})
      };
    });
  }

  /** Disconnect Linked billing: deletes the record and returns the sealed refresh token for best-effort revocation. */
  async op_claude_linked_delete(_args, now) {
    return this.tx(async tx => {
      const record = await tx.get(RECORD_KEY);
      assert(record, 'not_found', 'No Claude Linked billing connection on this account', 404);
      const states = [...(await tx.list({ prefix: STATE_PREFIX })).keys()];
      await tx.delete([RECORD_KEY, ...states]);
      await this.audit(tx, now, 'claude_linked.deleted', { connection_id: record.connection_id });
      return { deleted: true, connection_id: record.connection_id, sealed_refresh_token: record.sealed_refresh_token };
    });
  }

  /** Alarm: check Linked billing status daily while live (AN7 §11.1). */
  async checkDueLinkedBilling(now) {
    if (!linkedBillingOffered(this.env)) return null;
    const record = await this.storage.get(RECORD_KEY);
    if (!record || record.status !== 'live') return null;
    const dueAt = (record.checked_at ?? record.linked_at) + LINKED_BILLING_CHECK_INTERVAL_MS;
    if (dueAt > now) return dueAt;
    const checked = await checkLinkedBillingConnection(this.env, { userProfileId: record.user_profile_id, connectionId: record.connection_id }, now);
    if (checked.ok) {
      await this.op_claude_linked_result({ status: 'live' }, now);
      return now + LINKED_BILLING_CHECK_INTERVAL_MS;
    }
    if (checked.transient) return now + HOUR;
    await this.op_claude_linked_result({ status: 'needs_attention', code: checked.code, message: checked.message, event_kind: 'link_failed' }, now);
    return null;
  }
}
