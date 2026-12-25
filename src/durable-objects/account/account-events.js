import { charge, readBalance } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { rpc } from '../../utils/rpc.js';
import { signEvent, postEvent, WEBHOOK_ATTEMPTS, WEBHOOK_BACKOFF_MS } from '../../services/webhooks.js';
import { scheduleCompaction } from './shared.js';
import { MINUTE } from '../../utils/time.js';

/** Events sent per alarm; the rest go with the next one, a second later. */
const SEND_BATCH = 50;
const LOOKUP_RETRY_MS = MINUTE;

/**
 * Audit entries that are always takeover-sensitive (owner decision 2026-12-19: security changes
 * only, not the operational notices that are also emailed at once). Entries that only sometimes
 * are (a credential with dba:* actions, a raised limit) pass `security` to AccountDO.audit.
 * Requests anyone can make without signing in (recovery.requested, recovery.email_requested) are
 * left out: a stranger could spend the owner's balance with them.
 */
export const SECURITY_CHANGES = Object.freeze(new Set([
  'gate.waiting', 'gate.activated', 'gate.deleted', 'sign_in_gates.changed',
  'recovery_codes.created', 'recovery_code.used', 'recovery.approved', 'recovery.email_confirmed', 'recovery.email_completed',
  'key.created', 'key.leaked', 'app.connected', 'agent_key.created', 'enrollment_token.created',
  'account.clerk_linked', 'account.clerk_unlinked', 'account.sign_in_moved', 'account.sign_in_returned', 'account.email_changed', 'identity.linked', 'identity.unlinked',
  'assertion_issuer.added', 'trust_policy.created', 'device.reinstated',
  'account_events.enabled', 'account_events.disabled', 'account_events.webhook_changed',
  'audience.takeover_requested', 'audience.takeover_allowed', 'audience.taken_over',
  'audience.delegate_asked', 'audience.delegate_accepted', 'audience.delegate_started', 'audience.delegate_ended'
]));

/**
 * Account changes pushed to the owner's own audiences (task ^account-change-events, spec/events.md
 * §5a). Mixed into AccountDO (account-do.js).
 *
 * `acctev` lists the audiences that asked; the registry's record of each is checked again before
 * anything is sent, so an audience of another account never gets one. An event is queued in the
 * transaction of the change it reports (`acev:` rows), and paid and sent by the alarm, so neither
 * an endpoint nor an empty balance can hold up or undo the change itself.
 */
export class AccountEvents {
  /** Queue `entry` ({ id, type, at }) for every audience that asked for account changes. */
  async queueAccountEvent(tx, now, entry) {
    for (const audience of (await tx.get('acctev'))?.audiences ?? []) await this.putAccountEvent(tx, now, entry, audience);
  }

  /** `url` is given only for an audience's last event at an address it is leaving. */
  async putAccountEvent(tx, now, { id, type, at }, audience, url) {
    await tx.put(`acev:${new Date(at).toISOString()}:${id}:${audience}${url ? ':last' : ''}`, { audience, ...(url ? { url } : {}), entry: { id, type, at: Math.floor(at / 1000) }, attempts: 0, next_at: now });
    await this.scheduleWake(tx, now);
  }

  /**
   * Turn account changes on or off for an audience whose ownership the caller checked. The old
   * address (`was`) hears about being turned off or replaced, so whoever takes the account over
   * cannot silence it unnoticed.
   */
  async op_account_events_set({ audience, enabled, url = null, was = null }, now) {
    return this.tx(async tx => {
      const audiences = (await tx.get('acctev'))?.audiences ?? [];
      const had = audiences.includes(audience);
      if (enabled && !had) {
        await tx.put('acctev', { audiences: [...audiences, audience] });
        await this.audit(tx, now, 'account_events.enabled', { audience });
      } else if (!enabled && had) {
        const left = audiences.filter(a => a !== audience);
        if (left.length) await tx.put('acctev', { audiences: left }); else await tx.delete('acctev');
        const entry = await this.audit(tx, now, 'account_events.disabled', { audience });
        if (was) await this.putAccountEvent(tx, now, entry, audience, was);
      } else if (enabled && was && was !== url) {
        const entry = await this.audit(tx, now, 'account_events.webhook_changed', { audience });
        await this.putAccountEvent(tx, now, entry, audience, was);
      } else return { enabled };
      await scheduleCompaction(tx, now);
      return { enabled };
    });
  }

  /** Pay for and send what is due (from the alarm). Returns the next time something is due, or null. */
  async deliverAccountEvents(now) {
    const rows = [...await this.storage.list({ prefix: 'acev:' })];
    if (!rows.length) return null;
    let next = null; const later = at => { next = Math.min(next ?? Infinity, at); };
    for (const [, row] of rows) if (row.next_at > now) later(row.next_at);
    const ready = rows.filter(([, row]) => row.next_at <= now);
    if (ready.length > SEND_BATCH) later(now + 1000);
    const due = ready.slice(0, SEND_BATCH);
    const account = (await this.storage.get('profile'))?.account;

    // The address is looked up once, then kept with the event: replacing the webhook does not
    // redirect events already on their way to the old one.
    const unresolved = [...new Set(due.filter(([, row]) => !row.url).map(([, row]) => row.audience))];
    let urls = {};
    if (unresolved.length) { try { urls = await rpc(this.env.REGISTRY, 'global', 'account-event-webhooks', { owner: account, names: unresolved }); } catch { urls = null; } }

    const sends = [];
    for (const [key, row] of due) {
      const url = row.url ?? urls?.[row.audience];
      if (!url) {
        if (urls) await this.storage.delete(key); else later(now + LOOKUP_RETRY_MS);
        continue;
      }
      let paid;
      try { paid = row.paid ? row : await this.payAccountEvent(key, { ...row, url }, now); } catch { later(now + LOOKUP_RETRY_MS); continue; }
      if (paid) sends.push(this.sendAccountEvent(key, paid, account, now));
    }
    for (const at of await Promise.all(sends)) if (at !== null) later(at);
    return next;
  }

  /** Charge for one event before it is first sent. Returns the paid row, or null when dropped. */
  async payAccountEvent(key, row, now) {
    const drop = async () => {
      await this.tx(async tx => { await tx.delete(key); await this.audit(tx, now, 'account_events.unpaid', { audience: row.audience, entry: row.entry.id }); });
      return null;
    };
    try {
      const paid = await this.tx(async tx => {
        if ((await readBalance(tx, now, { flush: false })).balance_microdollars < price('account_event')) return null;
        await charge(tx, { kind: 'account_event', amount: price('account_event'), aggregate: true }, now);
        const next = { ...row, paid: true };
        await tx.put(key, next);
        return next;
      });
      return paid ?? await drop();
    } catch (error) {
      // No money is an outcome; tally being out of reach is not (the caller tries again later).
      if (error?.status === 402) return drop();
      throw error;
    }
  }

  /** One delivery attempt. Returns when to try again, or null when done with it. */
  async sendAccountEvent(key, row, account, now) {
    let ok = false;
    try { ok = (await postEvent(this.env, row.url, (await signEvent(this.env, row.audience, 'account.changed', { account, entries: [row.entry] }, now)).jws)).ok; } catch { ok = false; }
    if (ok) { await this.storage.delete(key); return null; }
    const attempts = row.attempts + 1;
    if (attempts >= WEBHOOK_ATTEMPTS) {
      await this.tx(async tx => { await tx.delete(key); await this.audit(tx, now, 'account_events.failed', { audience: row.audience, entry: row.entry.id }); });
      return null;
    }
    const next_at = now + WEBHOOK_BACKOFF_MS[attempts - 1];
    await this.storage.put(key, { ...row, attempts, next_at });
    return next_at;
  }
}
