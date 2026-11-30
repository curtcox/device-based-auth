import { assert } from '../../utils/errors.js';
import { charge, readBalance } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { randomId } from '../../utils/ids.js';
import { scheduleCompaction } from './shared.js';
import { JOINED_SITES, JOINED_LIFETIME, JOINED_CACHE_MS, fetchJoinedSummary, joinedGrants } from '../../services/joined.js';
import { FIRST_PARTY } from '../../services/first-party.js';
import { siteDiscovery } from '../../services/site-discovery.js';

const monthOf = now => new Date(now).toISOString().slice(0, 7);
const DAY = 86400000;

/** Joined balances and their explicit read-only consent. Mixed into AccountDO. */
export class AccountJoined {
  /** Store service consent atomically with its charge and the previous version's revocation. */
  async op_joined_enable({ sites, grants, status }, now) {
    // Internal RPC is trusted, but service records must never widen even through another caller.
    const catalog = Object.fromEntries(FIRST_PARTY.map(s => [s.name, { ...s, first_party: true, accept_access_tokens: true }]));
    assert(JSON.stringify(grants) === JSON.stringify(joinedGrants(sites, catalog)), 'invalid_service_grants', 'Only read-only service actions are allowed');
    const cid = randomId('crd');
    const result = await this.tx(async tx => {
      const settings = await this.settings(tx);
      const balance = await readBalance(tx, now, { flush: false });
      assert((balance.day.counts?.issue || 0) < settings.max_issues_per_day, 'issuance_limit', 'Daily issuance limit reached', 429);
      const paid = await charge(tx, { id: `issue-${cid}`, kind: 'issue', amount: price('issue') }, now);
      const previous = await tx.get('joined');
      if (previous?.cid) {
        const old = await tx.get(`cred:${previous.cid}`);
        if (old) await this.revokeOne(tx, old, now, 'Joined balance sharing changed');
      }
      const iat = Math.floor(now / 1000);
      const record = { cid, jti: `${cid}.1`, version: 1, kind: 'service', purpose: 'joined-view', device_id: randomId('dev'),
        aud: sites, grants, status, iat, exp: iat + JOINED_LIFETIME, lifetime: JOINED_LIFETIME,
        device: { name: 'devicebasedauth.org joined view', kind: 'service' }, source: 'joined', created_at: now,
        events: [{ at: now, type: 'issued', source: 'joined' }] };
      await tx.put(`cred:${cid}`, record);
      await tx.put('joined', { cid, cache: {}, last_read_at: now, thresholds: previous?.thresholds || {}, ...(previous?.next_alert_at ? { next_alert_at: previous.next_alert_at } : {}) });
      await this.audit(tx, now, 'joined.enabled', { cid, sites });
      await scheduleCompaction(tx, now);
      await this.scheduleWake(tx, now + JOINED_LIFETIME * 1000 * 2 / 3);
      return { cid, sites, state: 'active', cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
    });
    await this.deliverOutbox(now, { send: false });
    await this.alert({ title: 'Joined balance sharing enabled', body: `devicebasedauth.org may now read balances on ${sites.join(', ')}. Stop sharing on Sites.`, path: '#sites', tag: `joined-${cid}` }, now);
    return result;
  }

  /** Opt-in cache-only alerts; checking hourly is metered as a joined read. */
  async op_joined_thresholds({ thresholds }, now) {
    assert(thresholds && typeof thresholds === 'object' && !Array.isArray(thresholds), 'invalid_thresholds', 'thresholds must be an object');
    const allowed = new Set(FIRST_PARTY.map(s => s.name));
    for (const [site, value] of Object.entries(thresholds)) assert(allowed.has(site) && Number.isSafeInteger(value) && value >= 0, 'invalid_thresholds', 'Each threshold must be a nonnegative integer micro-dollar amount for a first-party site');
    return this.tx(async tx => {
      const state = await tx.get('joined');
      const record = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
      assert(record && !record.revoked_at && record.exp * 1000 > now, 'joined_paused', 'Enable balance sharing first', 409);
      const next = Object.keys(thresholds).length ? now + 3600000 : null;
      await tx.put('joined', { ...state, thresholds, alerted: {}, next_alert_at: next, alerts_paused: false });
      if (next) await this.scheduleWake(tx, next);
      return { thresholds, next_check_at: next, check_price_microdollars: price('joined_read') };
    });
  }

  /** Check cached balances only, and stop scheduling if the account cannot prepay another check. */
  async alertJoinedBalances(now) {
    const notices = [];
    const next = await this.tx(async tx => {
      const state = await tx.get('joined');
      if (!state?.next_alert_at || !Object.keys(state.thresholds || {}).length) return null;
      const record = await tx.get(`cred:${state.cid}`);
      if (!record || record.revoked_at || record.exp * 1000 <= now || now - state.last_read_at >= 30 * DAY) return null;
      if (state.next_alert_at > now) return state.next_alert_at;
      const balance = await readBalance(tx, now, { flush: false });
      if (balance.balance_microdollars < price('joined_read')) {
        await tx.put('joined', { ...state, next_alert_at: null, alerts_paused: true });
        return null;
      }
      await charge(tx, { kind: 'joined_read', amount: price('joined_read'), aggregate: true }, now);
      const alerted = { ...state.alerted };
      for (const [site, threshold] of Object.entries(state.thresholds)) {
        const cached = site === 'devicebasedauth.org' ? { joined: true, balance_microdollars: balance.balance_microdollars - price('joined_read'), as_of: new Date(now).toISOString() } : state.cache?.[site];
        if (!cached?.joined) continue;
        const low = cached.balance_microdollars < threshold;
        if (low && !alerted[site]) notices.push({ site, balance: cached.balance_microdollars, as_of: cached.as_of });
        alerted[site] = low;
      }
      const at = now + 3600000;
      await tx.put('joined', { ...state, alerted, next_alert_at: at });
      return at;
    });
    for (const notice of notices) await this.alert({ title: `Low balance on ${notice.site}`, body: `Last reported balance: ${notice.balance} µ$ (as of ${notice.as_of}). Open Sites to refresh or add credit.`, path: '#sites', tag: `joined-low-${notice.site}` }, now);
    return next;
  }

  /** Revocation also applies to bearer tokens already issued for the old status entry. */
  async op_joined_disable(_args, now) {
    await this.tx(async tx => {
      const state = await tx.get('joined');
      if (state?.cid) {
        const cred = await tx.get(`cred:${state.cid}`);
        if (cred) await this.revokeOne(tx, cred, now, 'Joined balance sharing stopped');
        await tx.delete('joined');
        await this.audit(tx, now, 'joined.disabled', { cid: state.cid });
      }
    });
    await this.deliverOutbox(now, { send: false });
    return { state: 'off' };
  }

  /** Renew only while recently read; never resurrect a revoked or expired consent. */
  async renewJoined(now) {
    return this.tx(async tx => {
      const state = await tx.get('joined');
      const cred = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
      if (!cred || cred.revoked_at || cred.exp * 1000 <= now) {
        // Cache lifetime is paid by issuance. Drop it when the consent ends.
        if (state && !cred) await tx.delete('joined');
        else if (state && (!state.paused || Object.keys(state.cache || {}).length)) await tx.put('joined', { ...state, cache: {}, paused: true });
        return null;
      }
      const due = (cred.iat + cred.lifetime * 2 / 3) * 1000;
      if (due > now) return due;
      if (now - state.last_read_at >= 30 * DAY) return cred.exp * 1000;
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

  /** Reserve the full read price before any token signing, sibling reads or cache writes. */
  async op_joined_read(args, now) {
    // Serialize fan-out per account: concurrent polling shares the first request's cache.
    const previous = this.joinedReadTail || Promise.resolve();
    let release;
    this.joinedReadTail = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await this.readJoined(args, now); } finally { release(); }
  }

  async readJoined({ fresh = false }, now) {
    const { state, record, account, own, paid } = await this.tx(async tx => {
      const paid = await charge(tx, { kind: 'joined_read', amount: price('joined_read'), aggregate: true }, now);
      const state = await tx.get('joined');
      const record = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
      const account = (await tx.get('profile'))?.account;
      if (state && record && !record.revoked_at && record.exp * 1000 > now) await tx.put('joined', { ...state, last_read_at: now });
      const balance = await readBalance(tx, now, { flush: false });
      return { state, record, account, paid, own: {
        site: 'devicebasedauth.org', joined: true, account, handle: null, status: 'active',
        balance_microdollars: balance.balance_microdollars, held_microdollars: 0,
        spent_today_microdollars: balance.day.spent_microdollars || 0,
        spent_month_microdollars: balance.month.spent_microdollars,
        caps: { daily_microdollars: null, monthly_microdollars: null }, refundable: true,
        links: { dashboard: `${this.env.APP_ORIGIN}/app.html`, deposit: `${this.env.APP_ORIGIN}/app.html#account` }, as_of: new Date(now).toISOString()
      } };
    });
    const active = record && !record.revoked_at && record.exp * 1000 > now;
    let cached = true; const errors = [];
    const results = await Promise.all(JOINED_SITES.map(async site => {
      const link_url = siteDiscovery(site).link_url;
      if (!active || !record.aud.includes(site.name)) return { site: site.name, joined: false, reason: active ? 'consent_required' : record ? 'paused' : 'consent_required', link_url };
      const previous = state.cache?.[site.name];
      if (!fresh && previous && now - (previous.attempted_at ?? previous.fetched_at) < JOINED_CACHE_MS) {
        if (previous.last_error) errors.push({ site: site.name, code: previous.last_error });
        return previous;
      }
      cached = false;
      const result = await fetchJoinedSummary(this.env, account, record, site, now);
      if (!result.error) return result;
      errors.push({ site: site.name, code: result.error });
      return previous?.joined ? { ...previous, stale: true, attempted_at: now, last_error: result.error } : { site: site.name, joined: false, reason: result.error, link_url, attempted_at: now, last_error: result.error };
    }));
    // A revoke or consent replacement while fetches were in flight must not refill its cache.
    if (active) await this.tx(async tx => {
      const current = await tx.get('joined'); const currentRecord = await tx.get(`cred:${record.cid}`);
      assert(current?.cid === record.cid && currentRecord && !currentRecord.revoked_at && currentRecord.exp * 1000 > Date.now(), 'joined_changed', 'Balance sharing changed; read again', 409);
      const cache = { ...current.cache };
      for (const result of results) if (result.fetched_at || result.attempted_at) cache[result.site] = result;
      if (!cached) await tx.put('joined', { ...current, cache });
    });
    const sites = [own, ...results.map(({ fetched_at: _fetched, attempted_at: _attempt, last_error: _error, ...result }) => result)];
    const total = sites.filter(s => s.joined).reduce((n, s) => n + s.balance_microdollars, 0);
    assert(Number.isSafeInteger(total), 'balance_overflow', 'Combined balance exceeds safe integer range', 502);
    return { thresholds: state?.thresholds || {}, alerts_paused: !!state?.alerts_paused, local_stub: this.env.ENVIRONMENT === 'local' && this.env.JOINED_STUBS === 'true', dba_account: account, state: active ? 'active' : record ? 'paused' : 'off', service_credential: active ? { cid: record.cid, sites: record.aud, expires_at: record.exp } : null,
      total_balance_microdollars: total, sites, errors, cached, identities: (await this.op_list_identities()).items, as_of: new Date(now).toISOString(), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
  }
}
