import { rpc } from '../../utils/rpc.js';
import { MINUTE } from '../../utils/time.js';
import { scheduleCompaction } from './shared.js';

const day = at => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const CAN = 'It can ask for the site’s online decisions, bind circles and send its events, and pays for what it asks. It cannot change the site’s settings.';

/** What each account is told, by its side and the step: title, body, and the audit entry's type. */
const NOTICES = Object.freeze({
  owner: {
    asked: ({ audience, account }) => ['audience.delegate_asked', `You asked ${account} to act for ${audience}`, `The account ${account} was asked to act for ${audience}. ${CAN} It starts 7 days after it accepts. If you did not ask for this, end it on the Audiences page and check your account.`],
    accepted: ({ audience, account, since }) => ['audience.delegate_accepted', `${account} may soon act for ${audience}`, `The account ${account} accepted. From ${day(since)} it may act for ${audience}. ${CAN} To stop it, end this on the Audiences page.`],
    started: ({ audience, account }) => ['audience.delegate_started', `${account} may now act for ${audience}`, `From now on the account ${account} may act for ${audience}. ${CAN} You can end this at any time on the Audiences page.`],
    ended: ({ audience, account }) => ['audience.delegate_ended', `${account} does not act for ${audience}`, `The account ${account} was named to act for ${audience}. That has ended: it may not act for the site.`]
  },
  delegate: {
    // A type of its own: anyone can ask, so it is not one of the account's own security changes.
    asked: ({ audience, owner }) => ['audience.delegation_offered', `You are asked to act for ${audience}`, `The account ${owner}, which owns ${audience}, asks your account to act for that site. You would pay for the online decisions and events you ask for. Accept or decline on the Audiences page; if you do not know them, do nothing.`],
    accepted: ({ audience, since }) => ['audience.delegate_accepted', `You accepted to act for ${audience}`, `From ${day(since)} your account may act for ${audience}, and pays for what it asks. If this was not you, end it on the Audiences page and check your account.`],
    started: ({ audience }) => ['audience.delegate_started', `Your account may now act for ${audience}`, `From now on your account may act for ${audience}, and pays for what it asks. You can end this at any time on the Audiences page.`],
    ended: ({ audience }) => ['audience.delegate_ended', `Your account no longer acts for ${audience}`, `Your account was named to act for ${audience}. That has ended, and requests it makes for the site are refused.`]
  }
});

/**
 * Both accounts' side of a site delegate (done/site_delegate.md): each hears when it is asked for,
 * accepted, started and ended. The registry decides; the profile row only holds when to say that it
 * started. Mixed into AccountDO (account-do.js): `this` is the Durable Object.
 */
export class AccountAudienceDelegate {
  /** One step. An account that does not exist hears nothing, and the caller is not told which it was. */
  async op_audience_delegate_told({ audience, owner, account, step, since }, now) {
    const profile = await this.storage.get('profile');
    if (!profile) return { ok: true };
    const isOwner = profile.account === owner;
    const [type, title, body] = NOTICES[isOwner ? 'owner' : 'delegate'][step]({ audience, owner, account, since });
    await this.tx(async tx => {
      await this.setDelegateStart(tx, audience, step === 'accepted' ? { owner, account, since } : null);
      await this.audit(tx, now, type, { audience, owner, account, ...(since ? { since } : {}) });
      await scheduleCompaction(tx, now);
      if (step === 'accepted') await this.scheduleWake(tx, since);
    });
    const notice = { title, body, path: '#audiences', tag: `delegate-${audience}` };
    this.notify(notice, now);
    // The owner's side is paid for when it asks. It hears even with emails off: this is a lasting power over its site.
    await this.emailNow(notice, now, { always: isOwner, paid: true });
    return { ok: true };
  }

  /** Remember when a delegate starts, to say so then; null forgets it. */
  async setDelegateStart(tx, audience, start) {
    const { delegate_starts: { [audience]: _was, ...others } = {}, ...profile } = await tx.get('profile');
    const starts = start ? { ...others, [audience]: start } : others;
    await tx.put('profile', Object.keys(starts).length ? { ...profile, delegate_starts: starts } : profile);
  }

  /** Alarm: say which delegates start now. The registry is asked first, since it may have ended unheard. */
  async checkDelegates(now) {
    const profile = await this.storage.get('profile');
    let next = null;
    for (const [audience, start] of Object.entries(profile?.delegate_starts ?? {})) {
      if (start.since > now) { next = Math.min(next ?? Infinity, start.since); continue; }
      try {
        const [found] = (await rpc(this.env.REGISTRY, 'global', 'delegates', { account: profile.account, name: audience })).items;
        if (found?.state === 'active' && found.account === start.account) await this.op_audience_delegate_told({ audience, ...start, step: 'started' }, now);
        else await this.tx(tx => this.setDelegateStart(tx, audience, null));
      } catch { next = Math.min(next ?? Infinity, now + MINUTE); }
    }
    return next;
  }
}
