import { rpc } from '../../utils/rpc.js';
import { MINUTE } from '../../utils/time.js';
import { TAKEOVER_LIMITS } from '../../utils/limits.js';
import { scheduleCompaction } from './shared.js';

// How long after a takeover starts to finish the alarm checks that this account heard the end of it.
const CLOSING_CHECK_MS = 10 * MINUTE;

const utc = at => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const reminderAt = t => t.due_at - TAKEOVER_LIMITS.reminderMs;

/** What the owner sees of requests to take over its sites. */
export const visibleTakeovers = takeovers => Object.entries(takeovers).map(([audience, { to, requested_at, due_at, expires_at, allowed_at }]) => ({ audience, to, requested_at, due_at, expires_at, ...(allowed_at ? { allowed_at } : {}) }));

/**
 * The owner's side of a site takeover (todo/owner_requests.md, ^audience-reclaim): another account
 * proved it runs the domain of a site this one registered. The registry decides; this account is
 * told at once and a day before the wait ends, shows the request on every dashboard page, and loses
 * what it had for the site when it moves. The profile row carries the requests, by site, so reading
 * the account shows them and the alarm finds them without a scan. Mixed into AccountDO
 * (account-do.js): `this` is the Durable Object.
 */
export class AccountAudienceTakeover {
  /** Change this account's request for `audience`; `change` returns the new one, or null to drop it. */
  async changeTakeover(tx, audience, change) {
    const profile = await tx.get('profile');
    const { [audience]: current, ...others } = profile?.takeovers ?? {};
    const next = await change(current);
    const takeovers = next ? { ...others, [audience]: next } : others;
    const { takeovers: _t, ...rest } = profile ?? {};
    await tx.put('profile', Object.keys(takeovers).length ? { ...rest, takeovers } : rest);
    return current;
  }

  /** The asking account paid for these emails, so an empty balance or fewer emails stops neither. */
  async tellTakeover(notice, now) {
    const full = { path: '#audiences', ...notice };
    this.notify(full, now);
    await this.emailNow(full, now, { always: true, paid: true });
  }

  announceTakeover(audience, { to, due_at }, now) {
    return this.tellTakeover({
      title: `Another account asks to take over ${audience}`, tag: `takeover-${audience}`,
      body: `The account ${to} proved that it runs ${audience}, a site registered to your account. From ${utc(due_at)} it can take the site over, and every credential your account issued for it is then revoked. To keep the site, refuse on the Audiences page before then. If you gave the domain away, do nothing.`
    }, now);
  }

  async op_audience_takeover_asked({ audience, to, requested_at, due_at, expires_at }, now) {
    const takeover = { to, requested_at, due_at, expires_at };
    await this.tx(async tx => {
      await this.changeTakeover(tx, audience, () => takeover);
      await this.audit(tx, now, 'audience.takeover_requested', { audience, to, due_at });
      await scheduleCompaction(tx, now);
      await this.scheduleWake(tx, reminderAt(takeover));
    });
    await this.announceTakeover(audience, takeover, now);
    return { ok: true };
  }

  /** The request ended without the site moving: `how` is refused or withdrawn. */
  async op_audience_takeover_ended({ audience, how }, now) {
    return this.tx(async tx => {
      const had = await this.changeTakeover(tx, audience, () => null);
      if (had) await this.audit(tx, now, `audience.takeover_${how}`, { audience, to: had.to });
      return { ok: true };
    });
  }

  async op_audience_takeover_allowed({ audience, allowed_at, due_at }, now) {
    return this.tx(async tx => {
      const had = await this.changeTakeover(tx, audience, t => t && { ...t, allowed_at, due_at });
      if (had && !had.allowed_at) await this.audit(tx, now, 'audience.takeover_allowed', { audience, to: had.to });
      return { ok: true };
    });
  }

  /** The site is about to move: have the alarm check, in case the call that says so never arrives. */
  async op_audience_takeover_closing({ audience }, now) {
    return this.tx(async tx => {
      const check_at = now + CLOSING_CHECK_MS;
      await this.changeTakeover(tx, audience, t => t && { ...t, check_at });
      await this.scheduleWake(tx, check_at);
      return { ok: true };
    });
  }

  /** The site now belongs to `to`: stop its account changes and revoke what this account issued for it. */
  async op_audience_lost({ audience, to }, now) {
    // First, so a failure part way leaves the request in place and the alarm does this again.
    const result = await this.op_revoke({ all: true, audience, reason: `${audience} was taken over by another account` }, now);
    const had = await this.tx(async tx => {
      const left = ((await tx.get('acctev'))?.audiences ?? []).filter(a => a !== audience);
      if (left.length) await tx.put('acctev', { audiences: left }); else await tx.delete('acctev');
      const was = await this.changeTakeover(tx, audience, () => null);
      if (was) await this.audit(tx, now, 'audience.taken_over', { audience, to, revoked: result.count });
      return was;
    });
    if (had) await this.tellTakeover({ title: `${audience} now belongs to another account`, tag: `takeover-${audience}`, body: `The account ${to} took over ${audience}. ${result.count} credential${result.count === 1 ? '' : 's'} your account issued for it ${result.count === 1 ? 'was' : 'were'} revoked.` }, now);
    return result;
  }

  /** One request, from the alarm: finish a move this account was not told of, remind, or forget it. */
  async checkTakeover(audience, takeover, now) {
    if (takeover.check_at <= now) {
      const { owner } = await rpc(this.env.REGISTRY, 'global', 'get', { name: audience });
      if (owner !== (await this.storage.get('profile')).account) return void await this.op_audience_lost({ audience, to: owner }, now);
      await this.tx(tx => this.changeTakeover(tx, audience, t => { if (!t) return null; const { check_at: _c, ...rest } = t; return rest; }));
    }
    if (takeover.expires_at <= now) return void await this.op_audience_takeover_ended({ audience, how: 'expired' }, now);
    if (takeover.reminded || takeover.allowed_at || reminderAt(takeover) > now) return undefined;
    await this.tx(tx => this.changeTakeover(tx, audience, t => t && { ...t, reminded: true }));
    if (takeover.due_at > now) await this.announceTakeover(audience, takeover, now);
    return undefined;
  }

  /** Alarm: see to every request that is due. Returns the next time one is, or null. */
  async checkTakeovers(now) {
    const pending = async () => Object.entries((await this.storage.get('profile'))?.takeovers ?? {});
    let failed = false;
    for (const [audience, takeover] of await pending()) {
      try { await this.checkTakeover(audience, takeover, now); } catch { failed = true; }
    }
    const next = (await pending()).map(([, t]) => Math.min(t.check_at ?? Infinity, t.reminded || t.allowed_at ? t.expires_at : reminderAt(t)));
    if (!next.length) return null;
    return failed ? now + MINUTE : Math.max(Math.min(...next), now + 1);
  }
}
