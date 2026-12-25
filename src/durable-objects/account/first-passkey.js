import { anySignIn } from './provider-sign-ins.js';
import { assert } from '../../utils/errors.js';
import { gateActive, gateKey } from '../gates.js';
import { noticeText } from '../../services/push.js';
import { REVERIFY_KINDS } from './shared.js';
import { DAY, HOUR } from '../../utils/time.js';

/** How long a first passkey added without a confirmation waits before it counts. */
const FIRST_PASSKEY_WAIT_MS = 72 * HOUR;
// A second notice goes out this long before it starts, for an owner who missed the first.
const REMINDER_MS = DAY;

/** What a client sees of a waiting passkey: what it is, when it starts and which browser added it. */
export const visibleFirstPasskey = wait => ({ gate: wait.gate, label: wait.label, requested_at: wait.requested_at, active_at: wait.active_at, added_by: { cid: wait.cid, name: wait.device_name ?? null } });

const utc = at => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The gates that can confirm the owner without the device `device_id`, as phrases. */
async function otherGates(tx, device_id, except) {
  const ways = [];
  for (const gate of (await tx.list({ prefix: 'gate:' })).values()) {
    if (gate.id === except || !gateActive(gate) || !REVERIFY_KINDS.includes(gate.kind)) continue;
    if (gate.kind === 'dba-device' && (gate.device_id === device_id || (await tx.get(`device:${gate.device_id}`))?.revoked_at)) continue;
    ways.push(`the gate “${gate.label}”`);
  }
  return ways;
}

/**
 * The first passkey of an account nothing else can confirm (done/clerk_free_accounts.md §3.4).
 * Every way to confirm an owner has to be set up while recently signed in, so an account made by
 * paying whose ten minutes passed with nothing set up could never add one. Its signed-in browser
 * may register a passkey that counts only after FIRST_PASSKEY_WAIT_MS: announced, shown on every
 * dashboard page, and cancelled by any dashboard sign-in or by revoking the browser that asked.
 * Until then the gate's state is `waiting`, which is active nowhere. The profile row carries the
 * wait ({ gate, label, cid, device_name, active_at, reminded }), so reading the account shows it and the alarm
 * finds it without a scan. Mixed into AccountDO (account-do.js): `this` is the Durable Object.
 */
export class AccountFirstPasskey {
  /** Refuse unless the device `device_id` is all this account has: no other way to prove the owner. */
  async assertNoOtherWay(tx, { device_id }, except = null) {
    const profile = await tx.get('profile');
    assert(!profile?.first_passkey, 'first_passkey_waiting', 'A passkey is already waiting to start; cancel it to ask again', 409, { active_at: profile?.first_passkey?.active_at });
    const ways = [];
    if (anySignIn(profile)) ways.push('its Google or GitHub sign-in');
    if ((await tx.get('recovery'))?.hashes?.length) ways.push('a recovery code');
    if (profile?.email_source === 'verified' && profile.email) ways.push('its verified email address');
    ways.push(...await otherGates(tx, device_id, except));
    assert(!ways.length, 'other_way_in', `This account can confirm it is you another way: ${ways.join(', ')}`, 409);
  }

  /** Unfinished registrations of this kind, so trying again never fills the gate list. */
  async dropUnfinishedFirstPasskeys(tx) {
    for (const [key, gate] of await tx.list({ prefix: 'gate:' })) if (gate.delayed && gate.state === 'pending') await tx.delete(key);
  }

  /** A registered first passkey starts waiting instead of counting at once. */
  async holdFirstPasskey(tx, gate, now) {
    const { activated_at: _a, ...rest } = gate;
    const waiting = { ...rest, state: 'waiting', active_at: now + FIRST_PASSKEY_WAIT_MS };
    await tx.put(gateKey(gate.id), waiting);
    const device = await tx.get(`device:${gate.delayed.device_id}`);
    await tx.put('profile', { ...await tx.get('profile'), first_passkey: { gate: gate.id, label: gate.label, cid: gate.delayed.cid, ...(device?.name ? { device_name: device.name } : {}), requested_at: now, active_at: waiting.active_at } });
    await this.scheduleWake(tx, waiting.active_at - REMINDER_MS);
    return waiting;
  }

  /** Forget the wait for gate `id` (it was deleted). */
  async forgetFirstPasskey(tx, id) {
    const profile = await tx.get('profile');
    if (profile?.first_passkey?.gate !== id) return;
    const { first_passkey: _f, ...rest } = profile;
    await tx.put('profile', rest);
  }

  async announceFirstPasskey({ label, active_at, id }, now) {
    const by = (await this.storage.get('profile'))?.first_passkey?.device_name;
    await this.alert({ title: 'A passkey will be able to confirm changes to your account', body: `“${noticeText(label)}”${by ? `, added by the browser “${noticeText(by)}”,` : ''} starts on ${utc(active_at)}. After that it can approve new devices and let a new browser into your account. If you did not add it, cancel it on the Gates page now, then revoke the browser that asked.`, url: `${this.env.APP_ORIGIN || ''}/docs/accounts.html#first-passkey-warning`, tag: `first-passkey-${id}` }, now);
  }

  /** Alarm: remind, then start the passkey, unless the browser that asked was revoked. Returns the next time. */
  async startDueFirstPasskey(now) {
    if (!(await this.storage.get('profile'))?.first_passkey) return null;
    const done = await this.tx(async tx => {
      const profile = await tx.get('profile');
      const wait = profile?.first_passkey;
      if (!wait) return {};
      if (wait.active_at > now) {
        if (wait.reminded || wait.active_at - REMINDER_MS > now) return { wait };
        await tx.put('profile', { ...profile, first_passkey: { ...wait, reminded: true } });
        return { wait: { ...wait, reminded: true }, remind: true };
      }
      const gate = await tx.get(gateKey(wait.gate));
      const cred = await tx.get(`cred:${wait.cid}`);
      await this.forgetFirstPasskey(tx, wait.gate);
      if (gate?.state !== 'waiting') return {};
      if (!cred || cred.revoked_at) {
        await tx.delete(gateKey(wait.gate));
        await this.audit(tx, now, 'gate.deleted', { id: gate.id, kind: gate.kind, reason: 'requester_revoked' });
        return { dropped: gate };
      }
      const { delayed: _d, active_at: _a, ...rest } = gate;
      const started = { ...rest, state: 'active', activated_at: now };
      await tx.put(gateKey(gate.id), started);
      await this.audit(tx, now, 'gate.activated', { id: gate.id, kind: gate.kind, delayed: true });
      return { started };
    });
    if (done.remind) await this.announceFirstPasskey({ ...done.wait, id: done.wait.gate }, now);
    if (done.started) await this.announceGate(done.started, now);
    if (done.dropped) await this.alert({ title: 'Passkey cancelled', body: `“${noticeText(done.dropped.label)}” will not start: the browser that added it was revoked.`, path: '#gates', tag: `first-passkey-${done.dropped.id}` }, now);
    return done.wait ? (done.wait.reminded ? done.wait.active_at : done.wait.active_at - REMINDER_MS) : null;
  }
}
