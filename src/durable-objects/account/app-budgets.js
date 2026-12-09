import { assert } from '../../utils/errors.js';
import { charge, readBalance, saveBalance } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { JOINED_SITES, fetchJoinedSummary } from '../../services/joined.js';

const monthOf = now => new Date(now).toISOString().slice(0, 7);

/** Soft combined app budgets; each sibling still enforces its own hard monthly cap. */
export class AccountAppBudgets {
  async checkAppBudgetConsent(tx, aud, now) {
    const state = await tx.get('joined');
    const service = state?.cid ? await tx.get(`cred:${state.cid}`) : null;
    assert(service && !service.revoked_at && service.exp * 1000 > now && aud.every(site => service.aud.includes(site)), 'app_sharing_required', 'Enable joined balance sharing for every app site before approving this app', 409);
    return service;
  }

  async op_app_budget_consent({ aud }, now) { await this.checkAppBudgetConsent(this.storage, aud, now); return {}; }

  /** Explicit owner check also resumes monitoring after a funding or sharing pause. */
  async op_app_budget_check({ cid }, now) { return this.serializeAppBudget(() => this.checkOneAppBudget(cid, now, true)); }

  async serializeAppBudget(work) {
    const previous = this.appBudgetTail || Promise.resolve(); let release;
    this.appBudgetTail = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await work(); } finally { release(); }
  }

  /** One app per alarm bounds work even when 32 apps fall due together. */
  async checkAppBudgets(now) {
    return this.serializeAppBudget(async () => {
      const index = (await this.storage.get('balance'))?.app_budgets || {};
      const due = Object.entries(index).find(([, at]) => at !== null && at <= now);
      if (due) await this.checkOneAppBudget(due[0], now, false);
      const next = Math.min(Infinity, ...Object.values((await this.storage.get('balance'))?.app_budgets || {}).filter(Number.isFinite));
      return Number.isFinite(next) ? Math.max(now + 1000, next) : null;
    });
  }

  async checkOneAppBudget(cid, now, force) {
    const snapshot = await this.tx(async tx => {
      const cred = await tx.get(`cred:${cid}`);
      if (force) assert(cred?.app_budget, 'not_found', 'Monitored app credential not found', 404);
      const balance = await readBalance(tx, now, { flush: false });
      const index = { ...balance.app_budgets };
      if (!cred || cred.revoked_at || cred.exp * 1000 <= now) {
        delete index[cid]; await saveBalance(tx, { ...balance, app_budgets: index });
        return { result: { cid, state: cred?.revoked_at ? 'revoked' : 'expired', cost_microdollars: 0 } };
      }
      assert(cred.app_budget, 'not_found', 'Monitored app credential not found', 404);
      if (cred.app_budget.exceeded_month === monthOf(now)) return { result: { cid, ...cred.app_budget, cost_microdollars: 0 } };
      let service;
      try { service = await this.checkAppBudgetConsent(tx, cred.aud, now); } catch (error) { if (error.code !== 'app_sharing_required') throw error; }
      if (!service || (!cred.app_budget.prepaid && balance.balance_microdollars < price('app_budget_check'))) {
        const reason = service ? 'insufficient_balance' : 'sharing_disabled';
        const budget = { ...cred.app_budget, state: 'paused', pause_reason: reason, next_check_at: null };
        await tx.put(`cred:${cid}`, { ...cred, app_budget: budget });
        await saveBalance(tx, { ...balance, app_budgets: { ...index, [cid]: null } });
        return { result: { cid, ...budget, cost_microdollars: 0 }, refusal: force ? reason : null,
          pauseNotice: cred.app_budget.state !== 'paused' ? { title: 'App budget monitoring paused', body: `${cred.app.name} (${cred.app.origin}): ${reason === 'insufficient_balance' ? 'add DBA funds' : 'restore joined sharing'}, then resume its budget checks. Per-site caps still apply; the combined limit is not being checked.`, path: `#credential/${cid}`, tag: `app-budget-${cid}` } : null };
      }
      const next = now + cred.app_budget.interval_seconds * 1000;
      let paid = { charged: 0 };
      if (cred.app_budget.prepaid) await saveBalance(tx, { ...balance, app_budgets: { ...index, [cid]: next } });
      else paid = await charge(tx, { kind: 'app_budget_check', amount: price('app_budget_check'), aggregate: true, annotate: state => { state.app_budgets = { ...state.app_budgets, [cid]: next }; } }, now);
      // Consume payment before signing a token or contacting a sibling. Setup prepays check one.
      await tx.put(`cred:${cid}`, { ...cred, app_budget: { ...cred.app_budget, prepaid: false, next_check_at: next } });
      await this.scheduleWake(tx, next);
      return { cred, service, account: (await tx.get('profile')).account, charged: paid.charged };
    });
    if (snapshot.pauseNotice) await this.alert(snapshot.pauseNotice, now);
    if (snapshot.refusal) assert(false, snapshot.refusal === 'insufficient_balance' ? snapshot.refusal : 'app_sharing_required', 'Budget monitoring needs funds and active joined sharing', snapshot.refusal === 'insufficient_balance' ? 402 : 409, { required_microdollars: price('app_budget_check'), links: { deposit: `${this.env.APP_ORIGIN}/app.html#account` } });
    if (snapshot.result) return snapshot.result;
    const { cred, service, account, charged } = snapshot;
    const results = await Promise.all(cred.aud.map(site => fetchJoinedSummary(this.env, account, service, JOINED_SITES.find(s => s.name === site), now, { credentials: [cid] })));
    const errors = results.filter(result => !result.joined).map(result => ({ site: result.site, code: result.error || result.reason }));
    const spend = Object.fromEntries(results.filter(result => result.joined).map(result => [result.site, result.spent_month_by_credential[cid]]));
    const total = Object.values(spend).reduce((sum, amount) => sum + amount, 0);
    assert(Number.isSafeInteger(total), 'balance_overflow', 'Combined app spend exceeds safe range', 502);
    let notice = null; let revoked = false;
    const result = await this.tx(async tx => {
      const current = await tx.get(`cred:${cid}`);
      // Never overwrite an owner revocation that landed while reads were in flight.
      if (!current || current.revoked_at) return { cid, state: 'revoked', cost_microdollars: charged };
      const joined = await tx.get('joined'); const sharing = await tx.get(`cred:${service.cid}`);
      if (joined?.cid !== service.cid || !sharing || sharing.revoked_at) errors.push({ site: 'devicebasedauth.org', code: 'sharing_changed' });
      const exceeded = !errors.some(error => error.code === 'sharing_changed') && total >= current.app_budget.limit_microdollars;
      const state = exceeded ? 'tripped' : errors.length ? 'unavailable' : 'active';
      const budget = { ...current.app_budget, prepaid: false, state, checked_at: now, month: monthOf(now), spent_microdollars: total, spent_by_site: spend, errors,
        next_check_at: exceeded ? null : now + current.app_budget.interval_seconds * 1000, pause_reason: null, ...(exceeded ? { exceeded_month: monthOf(now) } : {}) };
      const updated = { ...current, app_budget: budget };
      if (exceeded && budget.action === 'revoke') { await this.revokeOne(tx, updated, now, 'App combined monthly budget reached'); revoked = true; }
      else {
        if (exceeded) updated.confirmed_until = Math.min(updated.confirmed_until || 0, now);
        await tx.put(`cred:${cid}`, updated);
      }
      if (exceeded) {
        const balance = await readBalance(tx, now, { flush: false });
        // Unconfirmed apps resume checking at the next UTC month; revoked apps stay revoked.
        const next = budget.action === 'unconfirm' ? Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 1) : null;
        budget.next_check_at = next;
        await tx.put(`cred:${cid}`, { ...updated, app_budget: budget });
        await saveBalance(tx, { ...balance, app_budgets: { ...balance.app_budgets, [cid]: next } });
        if (next) await this.scheduleWake(tx, next);
      }
      if (state !== current.app_budget.state && (exceeded || state === 'unavailable')) notice = {
        title: exceeded ? 'App budget reached' : 'App budget check unavailable',
        body: exceeded ? `${current.app.name} (${current.app.origin}) reached ${total} µ$ this month. ${budget.action === 'revoke' ? 'Its credential was revoked.' : 'Its confirmation is paused until next month; offline confirmations last until expiry.'}` : `${current.app.name}: some sites did not report current spend. Per-site caps still apply; the combined limit cannot be fully checked.`,
        path: `#credential/${cid}`, tag: `app-budget-${cid}`
      };
      return { cid, ...budget, cost_microdollars: charged };
    });
    if (revoked) await this.deliverOutbox(now, { send: false });
    if (notice) await this.alert(notice, now);
    return result;
  }
}
