import { charge, readBalance } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { randomId } from '../../utils/ids.js';
import { flagEnabled } from '../../providers/registry.js';
import { activeSigner, issuerName } from '../../services/issuer.js';
import { DBA_EVENT_SOURCE, EVENT_SOURCES } from '../../services/joined-events.js';
import { JOINED_SITES } from '../../services/joined.js';
import { joinedEndpoint } from '../../services/joined-local-origins.js';
import { signSiteEvent } from '../../../packages/verify/src/site-events.js';
import { MINUTE, HOUR_SECONDS } from '../../utils/time.js';

export const LINK_EVENT_OUTBOX = 'lnev:';
export const LINK_EVENT_ATTEMPTS = 2;
export const LINK_EVENT_MAX_PENDING = 50;
export const LINK_EVENT_MAX_AGE_MS = 10 * MINUTE;
const BATCH = 10;
const RETRY_MS = MINUTE;
const live = (record, now) => record?.kind === 'service' && record.purpose === 'events' && !record.revoked_at && record.exp * 1000 > now;

/** A verified link generation; legacy records fall back to their last verification time. */
export const linkEpoch = link => link.token_epoch ?? String(link.verified_at ?? link.created_at);

/** Add a separately prepaid lifecycle event to the triggering operation's response. */
export function withLinkEventPayment(paid, event) {
  return event ? { ...paid, charged: paid.charged + event.cost_microdollars, balance_microdollars: event.balance_microdollars, event_cost_microdollars: event.cost_microdollars } : paid;
}

/** DBA's provider-link events (B17 VX2): transactional staging, bounded alarm delivery. */
export class AccountLinkEvents {
  /**
   * A broker result is about the exact token generation it used. Ignore a delayed answer after
   * deletion or re-verification. 429 reports a vendor rate/quota limit, never an inferred bill.
   * Its retry window coalesces repeat notices; a later success re-arms notification immediately.
   */
  async op_broker_link_result({ id, token_epoch, status, retry_after_s = 60 }, now) {
    if ([401, 403].includes(status)) {
      const saved = await this.saveLink(id, { status: 'needs_attention', vendor_limited_until: undefined,
        last_error: { code: `vendor_${status}`, message: 'The vendor refused a model request authorized by this link; check its permissions and verify it again.', at: now } }, now, 'link.broker_failed', token_epoch);
      if (saved) for (const key of this.linkTokens().keys()) if (key.startsWith(`${id}:`)) this.linkTokens().delete(key);
      return saved?.event ?? {};
    }
    return this.tx(async tx => {
      const link = await tx.get(`lnk:${id}`);
      if (!link || link.status !== 'live' || linkEpoch(link) !== token_epoch) return {};
      if (status >= 200 && status < 300) {
        if (link.vendor_limited_until) { const next = { ...link }; delete next.vendor_limited_until; await tx.put(`lnk:${id}`, next); }
        return {};
      }
      if (status !== 429 || link.vendor_limited_until > now) return {};
      const seconds = Number.isSafeInteger(retry_after_s) ? Math.min(HOUR_SECONDS, Math.max(1, retry_after_s)) : 60;
      const next = { ...link, vendor_limited_until: now + seconds * 1000 };
      await tx.put(`lnk:${id}`, next);
      await this.audit(tx, now, 'link.limited', { link: id, provider: link.provider, reason: 'vendor_429', retry_after_s: seconds });
      return await this.queueLinkEvent(tx, next, 'link_limited', { status: 'at_limit', reason: 'vendor_429', vendor_status: 429, retry_after_s: seconds }, now) ?? {};
    });
  }

  /**
   * Stage only an explicitly selected type, prepaid before any delivery work. Called in the
   * link-state transaction: a rollback stages and charges nothing. An event fee never blocks the
   * underlying operation when funds or queue space run out. No vendor-controlled text is stored.
   */
  async queueLinkEvent(tx, link, suffix, data, now) {
    return this.queueDbaEvent(tx, `${link.provider}.${suffix}`, { link: link.id, provider: link.provider, ...data }, now);
  }

  /** Stage one of DBA's own site events of `type` (see queueLinkEvent), or null when it is not wanted or not paid. */
  async queueDbaEvent(tx, type, data, now) {
    if (!flagEnabled(this.env, 'd37_prices')) return null;
    if (!EVENT_SOURCES[DBA_EVENT_SOURCE].includes(type)) return null;
    const state = await tx.get('events');
    const record = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
    if (!live(record, now) || !record.sources?.[DBA_EVENT_SOURCE]?.includes(type)) return null;
    if ((await tx.list({ prefix: LINK_EVENT_OUTBOX, limit: LINK_EVENT_MAX_PENDING })).size >= LINK_EVENT_MAX_PENDING) return null;
    const fee = price('provider_event');
    if ((await readBalance(tx, now, { flush: false })).balance_microdollars < fee) return null;
    const paid = await charge(tx, { kind: 'provider_event', amount: fee, aggregate: true }, now);
    const jti = randomId('evt', 16);
    await tx.put(`${LINK_EVENT_OUTBOX}${jti}`, { jti, cid: record.cid, type, created_at: now, next_at: now + 1000, attempts: 0,
      data: { observed_at: now, ...data, charged_microdollars: paid.charged } });
    await this.scheduleWake(tx, now + 1000);
    return { jti, cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
  }

  /**
   * The owner's own message to the devicebasedauth.org Chat app in a space this account bound
   * (services/google-chat-app.js): queued as a `google.event` (event chat.message) for the topic and
   * budget the owner chose for DBA's events, and charged provider_event like any other.
   */
  async op_chat_app_inbound({ space, message, text }, now) {
    return this.tx(async tx => {
      if (!(await tx.get(`pinst:google_chat:app:${space}`))) return { queued: false, reason: 'not_bound' };
      const queued = await this.queueDbaEvent(tx, 'google.event', { source: 'chat_app', event: 'chat.message', space: `spaces/${space}`, ...(message ? { message } : {}), text }, now);
      return queued ? { queued: true, ...queued } : { queued: false, reason: 'not_forwarded' };
    });
  }

  /**
   * One delivery attempt: pin the consent version that authorized the event. Replacing or
   * revoking it stops queued events, so an old event never moves to a newly chosen topic.
   * The bearer token is freshly minted and stays in memory. A retry keeps jti and re-signs iat.
   */
  async attemptLinkEvent(item, now) {
    if (!flagEnabled(this.env, 'd37_prices')) return 'done';
    const state = await this.storage.get('events');
    const record = state?.cid ? await this.storage.get(`cred:${state.cid}`) : null;
    if (state?.cid !== item.cid || !live(record, now) || !record.sources?.[DBA_EVENT_SOURCE]?.includes(item.type)) return 'done';
    const account = (await this.storage.get('profile'))?.account;
    let grant;
    try { grant = await this.op_joined_events_token({ source: DBA_EVENT_SOURCE, cid: item.cid }, now); }
    catch (error) { if (['events_paused', 'source_not_allowed'].includes(error.code)) return 'done'; throw error; }
    const body = await signSiteEvent({ iss: issuerName(this.env), acct: account, jti: item.jti, iat: Math.floor(now / 1000), type: item.type, data: item.data }, await activeSigner(this.env));
    const site = JOINED_SITES.find(site => site.name === 'subetha.us');
    const response = await (this.env.JOINED_FETCH || fetch)(joinedEndpoint(this.env, site, `https://subetha.us/${grant.topic}`), {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(3000),
      headers: { Authorization: `Bearer ${grant.token}`, 'Content-Type': 'application/jwt', 'Idempotency-Key': item.jti }, body
    });
    await response.body?.cancel();
    // Terminal 4xx includes a missing topic, insufficient Subetha credit or its budget refusal.
    return response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429) ? 'done' : 'retry';
  }

  /** Deliver at most ten entries per alarm, twice at most, within ten minutes of the fact. */
  async deliverLinkEvents(now) {
    let next = null; let handled = 0;
    // Scan the bounded queue, not just its first ten random ids: sleeping retries must not hide
    // newer due entries or spin an alarm every second until those retries wake.
    for (const [key, item] of await this.storage.list({ prefix: LINK_EVENT_OUTBOX, limit: LINK_EVENT_MAX_PENDING })) {
      if (item.next_at > now && now - item.created_at < LINK_EVENT_MAX_AGE_MS) { next = Math.min(next ?? Infinity, item.next_at); continue; }
      if (handled++ >= BATCH) { next = Math.min(next ?? Infinity, now + 1000); continue; }
      if (now - item.created_at >= LINK_EVENT_MAX_AGE_MS) { await this.storage.delete(key); continue; }
      let outcome;
      try { outcome = await this.attemptLinkEvent(item, now); } catch { outcome = 'retry'; }
      if (outcome === 'done' || item.attempts + 1 >= LINK_EVENT_ATTEMPTS) { await this.storage.delete(key); continue; }
      const retry = { ...item, attempts: item.attempts + 1, next_at: now + RETRY_MS };
      await this.storage.put(key, retry);
      next = Math.min(next ?? Infinity, retry.next_at);
    }
    return next;
  }
}
