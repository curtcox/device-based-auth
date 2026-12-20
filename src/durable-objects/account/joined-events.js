import { assert } from '../../utils/errors.js';
import { charge, readBalance } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { randomId } from '../../utils/ids.js';
import { scheduleCompaction } from './shared.js';
import { rpc } from '../../utils/rpc.js';
import { signEvent, postEvent, WEBHOOK_ATTEMPTS, WEBHOOK_BACKOFF_MS } from '../../services/webhooks.js';
import { EVENTS_AUDIENCE, EVENTS_LIFETIME, EVENT_SOURCES, DBA_EVENT_SOURCE, eventConsent, eventGrants, eventToken } from '../../services/joined-events.js';
import { DAY } from '../../utils/time.js';

const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const monthOf = now => new Date(now).toISOString().slice(0, 7);
const RECEIPT_WINDOW_S = 660;
const MAX_RECEIPTS = 32;
const live = (record, now) => record && !record.revoked_at && record.exp * 1000 > now;

/** Site events through subetha (task B11 J7): explicit consent and publish tokens. Mixed into AccountDO. */
export class AccountJoinedEvents {
  /** Owner view of the consent; no secrets, no tokens. */
  async op_joined_events_get(_args, now) {
    const state = await this.storage.get('events');
    const record = state?.cid ? await this.storage.get(`cred:${state.cid}`) : null;
    if (!record) return { state: 'off', available: EVENT_SOURCES };
    return { available: EVENT_SOURCES, state: live(record, now) ? 'active' : 'paused', cid: record.cid, topic: record.topic, sources: record.sources, budget_microdollars_per_month: record.budget,
      expires_at: record.exp, last_token_at: state.last_token_at || null, renew_price_microdollars: price('renew'), token_price_microdollars: price('event_token') };
  }

  /**
   * Store the consent atomically with its issue charge and the previous version's revocation.
   * The caller checked the recent sign-in, funds, the joined view and subetha's opt-in.
   */
  async op_joined_events_enable({ consent, status }, now) {
    // Internal RPC is trusted, but the record must never widen even through another caller.
    const { topic, sources, budget } = eventConsent({ topic: consent?.topic, sources: consent?.sources, budget_microdollars_per_month: consent?.budget });
    const cid = randomId('crd');
    const result = await this.tx(async tx => {
      const settings = await this.settings(tx);
      const balance = await readBalance(tx, now, { flush: false });
      assert((balance.day.counts?.issue || 0) < settings.max_issues_per_day, 'issuance_limit', 'Daily issuance limit reached', 429);
      // Every source must be a site whose link the owner already sees in the joined view.
      const joined = await tx.get('joined');
      const view = joined?.cid ? await tx.get(`cred:${joined.cid}`) : null;
      assert(live(view, now), 'joined_required', 'Turn on "Show these balances here" first, so DBA can see which sites are linked', 409);
      for (const site of Object.keys(sources)) {
        if (site === DBA_EVENT_SOURCE) continue; // DBA already owns this account; it needs no self-link.
        assert(view.aud.includes(site) && joined.cache?.[site]?.joined === true, 'source_not_linked', `${site} is not linked and shown on Sites; link it and refresh first`, 409);
      }
      assert(view.aud.includes(EVENTS_AUDIENCE) && joined.cache?.[EVENTS_AUDIENCE]?.joined === true, 'source_not_linked', 'subetha.us must be linked and shown on Sites to deliver events', 409);
      // Publishers post to a literal topic: subetha resolves "@me/" only inside grants.
      const handle = joined.cache[EVENTS_AUDIENCE].handle;
      if (topic.startsWith('@me/')) assert(typeof handle === 'string' && HANDLE.test(handle) && handle !== 'me', 'handle_required', 'Choose a subetha @handle first, or name a t_… topic', 409);
      const target = topic.startsWith('@me/') ? `@${handle}/${topic.slice(4)}` : topic;
      const paid = await charge(tx, { id: `issue-${cid}`, kind: 'issue', amount: price('issue') }, now);
      const previous = await tx.get('events');
      if (previous?.cid) {
        const old = await tx.get(`cred:${previous.cid}`);
        if (old) await this.revokeOne(tx, old, now, 'Site events changed');
      }
      const iat = Math.floor(now / 1000);
      const record = { cid, jti: `${cid}.1`, version: 1, kind: 'service', purpose: 'events', device_id: randomId('dev'),
        aud: [EVENTS_AUDIENCE], grants: eventGrants({ topic: target, budget }), topic: target, sources, budget, status, iat, exp: iat + EVENTS_LIFETIME, lifetime: EVENTS_LIFETIME,
        device: { name: 'devicebasedauth.org site events', kind: 'service' }, source: 'joined-events', created_at: now,
        events: [{ at: now, type: 'issued', source: 'joined-events' }] };
      await tx.put(`cred:${cid}`, record);
      await tx.put('events', { cid, created_at: now, last_token_at: null });
      await this.queueConsent(tx, now, previous?.cid ? (await tx.get(`cred:${previous.cid}`))?.sources : null, sources);
      await this.audit(tx, now, 'joined.events_enabled', { cid, topic: target, sources: Object.keys(sources) });
      await scheduleCompaction(tx, now);
      await this.scheduleWake(tx, now + EVENTS_LIFETIME * 1000 * 2 / 3);
      return { state: 'active', cid, topic: target, sources, budget_microdollars_per_month: budget, expires_at: record.exp, cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
    });
    await this.deliverOutbox(now, { send: false });
    await this.alert({ title: 'Site events enabled', body: `${Object.keys(sources).join(', ')} may now publish events to ${result.topic} on subetha.us (up to $${(budget / 1e6).toFixed(2)} a month). Stop them on Sites.`, path: '#sites', tag: `events-${cid}` }, now);
    return result;
  }

  /** Revocation also stops publish tokens already issued, through the status list. */
  async op_joined_events_disable(_args, now) {
    await this.tx(async tx => {
      const state = await tx.get('events');
      if (!state?.cid) return;
      const cred = await tx.get(`cred:${state.cid}`);
      if (cred) await this.revokeOne(tx, cred, now, 'Site events stopped');
      await this.queueConsent(tx, now, cred?.sources, {});
      await tx.delete('events');
      await this.audit(tx, now, 'joined.events_disabled', { cid: state.cid });
    });
    await this.deliverOutbox(now, { send: false });
    return { state: 'off' };
  }

  /**
   * A publish token for one source site. The route checked the caller owns that site's audience and
   * charged it; this checks the live consent and records the use (once a day, so renewal knows).
   */
  async op_joined_events_token({ source, cid }, now) {
    const { state, record, account } = await this.tx(async tx => {
      const state = await tx.get('events');
      assert(cid === undefined || state?.cid === cid, 'events_paused', 'Site event consent changed before delivery', 409);
      const record = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
      const account = (await tx.get('profile'))?.account;
      if (live(record, now) && record.sources?.[source] && (!state.last_token_at || now - state.last_token_at >= DAY)) await tx.put('events', { ...state, last_token_at: now });
      return { state, record, account };
    });
    assert(state && account, 'events_paused', 'Site events are not enabled for this account', 409);
    return eventToken(this.env, account, record, source, now);
  }

  /**
   * A verified account event the source already published (spec/site-events.md): mark that site's
   * cached summary stale so the next joined read fetches it. Only for consented source/type pairs;
   * each (site, jti) applies once within the event age window, so a replay changes nothing.
   */
  async op_joined_events_receipt({ site, type, jti, iat }, now) {
    return this.tx(async tx => {
      const state = await tx.get('events');
      const record = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
      assert(live(record, now), 'events_paused', 'Site events are not enabled for this account', 409);
      assert(record.sources?.[site]?.includes(type), 'source_not_allowed', `${site} may not send ${type} to this account`, 403);
      const joined = await tx.get('joined');
      if (!joined) return { invalidated: false, duplicate: false };
      const key = `${site}:${jti}`;
      // Kept just past the verifier's age window plus clock skew; older events are refused anyway.
      const receipts = (joined.receipts || []).filter(r => r.iat >= Math.floor(now / 1000) - RECEIPT_WINDOW_S);
      if (receipts.some(r => r.key === key)) return { invalidated: false, duplicate: true };
      assert(receipts.length < MAX_RECEIPTS, 'too_many_receipts', 'Too many account events in ten minutes; try later', 429);
      const cache = { ...joined.cache };
      const invalidated = !!cache[site];
      if (invalidated) cache[site] = { ...cache[site], attempted_at: 0 };
      await tx.put('joined', { ...joined, cache, receipts: [...receipts, { key, iat }] });
      return { invalidated, duplicate: false };
    });
  }

  /**
   * Tell each source whose allowed types changed (an `events.consent` webhook, spec/events.md), so a
   * site asks for publish tokens only for accounts that consented. One pending entry per site: a
   * newer change replaces an undelivered one. Prepaid by the consent's issue price.
   */
  async queueConsent(tx, now, before, after) {
    for (const site of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
      if (site === DBA_EVENT_SOURCE) continue; // The local producer reads this consent directly.
      const types = after?.[site] || [];
      if (JSON.stringify(types) === JSON.stringify(before?.[site] || [])) continue;
      await tx.put(`evpush:${site}`, { site, types, version: now, attempts: 0, next_at: now });
      // Sent by the alarm right after this request, never while the owner waits.
      await this.scheduleWake(tx, now);
    }
  }

  /** Deliver due consent notices with the revocation webhooks' backoff; returns the next due time. */
  async deliverConsent(now) {
    const pending = await this.storage.list({ prefix: 'evpush:' });
    if (!pending.size) return null;
    const account = (await this.storage.get('profile'))?.account;
    let urls = {}; let next = null;
    const due = [...pending.values()].filter(item => item.next_at <= now);
    if (due.length) { try { urls = await rpc(this.env.REGISTRY, 'global', 'webhooks', { names: due.map(item => item.site) }); } catch { urls = null; } }
    for (const [key, item] of pending) {
      if (item.next_at > now) { next = Math.min(next ?? Infinity, item.next_at); continue; }
      if (urls && (!urls[item.site] || !account)) { await this.storage.delete(key); continue; }
      let ok = false;
      if (urls) {
        try { ok = (await postEvent(this.env, urls[item.site], (await signEvent(this.env, item.site, 'events.consent', { account, types: item.types, version: item.version }, now)).jws)).ok; } catch { ok = false; }
      }
      if (ok || item.attempts + 1 >= WEBHOOK_ATTEMPTS) { await this.storage.delete(key); continue; }
      const retry = { ...item, attempts: item.attempts + 1, next_at: now + WEBHOOK_BACKOFF_MS[item.attempts] };
      await this.storage.put(key, retry); next = Math.min(next ?? Infinity, retry.next_at);
    }
    if (next !== null) await this.alarmBy(next);
    return next;
  }

  /** Renew while a source asked for a token in the last 30 days; never resurrect a revoked consent. */
  async renewJoinedEvents(now) {
    return this.tx(async tx => {
      const state = await tx.get('events');
      const cred = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
      if (!live(cred, now)) { if (state && !cred) await tx.delete('events'); return null; }
      const due = (cred.iat + cred.lifetime * 2 / 3) * 1000;
      if (due > now) return due;
      // Unused for a month: let it lapse (shown as paused) rather than charge for idle consent.
      if (now - (state.last_token_at || state.created_at) >= 30 * DAY) return cred.exp * 1000;
      const cap = (await this.settings(tx)).max_renewals_per_credential_per_month;
      const used = cred.renewals?.period === monthOf(now) ? cred.renewals.count : 0;
      const balance = await readBalance(tx, now, { flush: false });
      if (balance.balance_microdollars < price('renew') || (cap !== null && used >= cap)) return Math.min(cred.exp * 1000, now + DAY);
      await charge(tx, { id: `renew-${cred.cid}-${cred.version + 1}`, kind: 'renew', amount: price('renew') }, now);
      const iat = Math.floor(now / 1000); const version = cred.version + 1;
      await tx.put(`cred:${cred.cid}`, { ...cred, version, jti: `${cred.cid}.${version}`, iat, exp: iat + cred.lifetime,
        renewed_at: now, renewals: { period: monthOf(now), count: used + 1 }, events: [...cred.events, { at: now, type: 'renewed' }].slice(-20) });
      await this.audit(tx, now, 'credential.renewed', { cid: cred.cid });
      await scheduleCompaction(tx, now);
      return (iat + cred.lifetime * 2 / 3) * 1000;
    });
  }
}
