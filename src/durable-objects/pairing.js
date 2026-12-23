import { assert } from '../utils/errors.js';
import { PAIRING_LIMITS } from '../utils/limits.js';

/**
 * One pairing (spec/pairing.md), kept by EnrollmentDO in an object named by its code. Its status:
 * open (the code is on a screen) → read (the other device read it) → approved or denied; or expired.
 */
const KEY = 'pairing';

/** The entry with its status as of `now`, or null. */
async function current(storage, now) {
  const entry = await storage.get(KEY);
  if (!entry) return null;
  return ['open', 'read'].includes(entry.status) && now >= entry.ends_at ? { ...entry, status: 'expired' } : entry;
}

const save = async (storage, entry) => { await storage.put(KEY, entry); return entry; };

export const PAIRING_OPERATIONS = {
  'pair-open': async (storage, { entry }, now) => {
    assert(!await storage.get(KEY), 'pair_code_taken', 'Try again for another code', 409);
    await storage.setAlarm(now + PAIRING_LIMITS.keepMs);
    return save(storage, { ...entry, status: 'open', ends_at: now + PAIRING_LIMITS.codeMs });
  },
  /** The other device read the code: once, while it is open, and only a code of the kind it expects. */
  'pair-read': async (storage, { kind, patch, network }, now) => {
    const entry = await current(storage, now);
    assert(entry && entry.status !== 'expired', 'pair_code_expired', 'That code is wrong or has run out. Codes last 2 minutes: use the one on the other screen now', 404);
    assert(entry.kind === kind, 'pair_code_wrong_side', kind === 'request' ? 'That code is from a device that is already signed in. Enter it on the new device instead' : 'That code is from a device that is not signed in. Enter it on your signed-in device instead', 409);
    assert(entry.status === 'open', 'pair_code_used', 'Another device has read that code already. If it was not yours, refuse it there and get a new code', 409);
    return save(storage, { ...entry, ...patch, same_network: entry.network === network, status: 'read', ends_at: now + PAIRING_LIMITS.decideMs });
  },
  'pair-get': (storage, _args, now) => current(storage, now),
  'pair-decide': async (storage, { account, result }, now) => {
    const entry = await current(storage, now);
    assert(entry && entry.account === account, 'pairing_not_found', 'This code is over; start again', 404);
    assert(entry.status === 'read' || (entry.status === 'open' && result.status === 'denied'), 'already_decided', `This pairing is already ${entry.status}`, 409);
    return save(storage, { ...entry, ...result });
  }
};
