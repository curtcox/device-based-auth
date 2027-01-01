import { assert } from '../utils/errors.js';
import { PAIRING_LIMITS } from '../utils/limits.js';

/**
 * One pairing (spec/pairing.md), kept by EnrollmentDO in an object named by its code. Its status:
 * open (the code is on a screen) → read (the other device read it) → approved or denied; or expired.
 * Between open and read, an offered code may be compared: a device that is signed in too read it, to
 * say which account each is in before anything is decided.
 */
const KEY = 'pairing';
const UNDECIDED = ['open', 'compared', 'read'];

/** The entry with its status as of `now`, or null. */
async function current(storage, now) {
  const entry = await storage.get(KEY);
  if (!entry) return null;
  return UNDECIDED.includes(entry.status) && now >= entry.ends_at ? { ...entry, status: 'expired' } : entry;
}

const save = async (storage, entry) => { await storage.put(KEY, entry); return entry; };
/** Save the next step, for a person to decide on: what holds it is erased only well after that. */
async function awaitDecision(storage, entry, now) {
  await storage.setAlarm(now + PAIRING_LIMITS.keepMs);
  return save(storage, { ...entry, ends_at: now + PAIRING_LIMITS.decideMs });
}

/** The entry whose code a device just read, if it may: in time, and a code of the kind it expects. */
async function onScreen(storage, kind, now) {
  const entry = await current(storage, now);
  assert(entry && entry.status !== 'expired', 'pair_code_expired', 'That code is wrong or has run out. Codes last 2 minutes: use the one on the other screen now', 404);
  assert(entry.kind === kind, 'pair_code_wrong_side', kind === 'request' ? 'That code is from a device that is already signed in. Enter it on the new device instead, or compare the two accounts' : 'That code is from a device that is not signed in. Enter it on your signed-in device instead', 409);
  return entry;
}
const unread = open => assert(open, 'pair_code_used', 'Another device has read that code already. If it was not yours, refuse it there and get a new code', 409);

export const PAIRING_OPERATIONS = {
  'pair-open': async (storage, { entry, for_ms = PAIRING_LIMITS.codeMs }, now) => {
    assert(!await storage.get(KEY), 'pair_code_taken', 'Try again for another code', 409);
    await storage.setAlarm(now + PAIRING_LIMITS.keepMs);
    return save(storage, { ...entry, status: 'open', ends_at: now + for_ms });
  },
  /**
   * The other device read the code: once, while it is open, and only a code of the kind it expects.
   * After a comparison only the device that compared may, which `comparison` shows.
   */
  'pair-read': async (storage, { kind, patch, network, comparison }, now) => {
    const entry = await onScreen(storage, kind, now);
    unread(entry.status === 'open' || (entry.status === 'compared' && comparison === entry.compared.id));
    return awaitDecision(storage, { ...entry, ...patch, same_network: entry.network === network, status: 'read' }, now);
  },
  /** A signed-in device read the code of another: from now on the code is that one's alone. */
  'pair-compare': async (storage, { compared }, now) => {
    const entry = await onScreen(storage, 'offer', now);
    unread(entry.status === 'open');
    return awaitDecision(storage, { ...entry, compared, status: 'compared' }, now);
  },
  /** The device that compared asks the one that showed the code to join its account instead, with a code of its own. */
  'pair-invite': async (storage, { comparison, account, invite }, now) => {
    const entry = await current(storage, now);
    assert(entry?.status === 'compared' && entry.compared.id === comparison && entry.compared.account === account, 'pairing_not_found', 'This comparison is over; start again', 404);
    return save(storage, { ...entry, invite });
  },
  /** The signed-in device asks its account's gates to confirm it: the new device may hold the passkey, so it gets the link to answer with. */
  'pair-ask': async (storage, { account, confirm }, now) => {
    const entry = await current(storage, now);
    assert(entry?.status === 'read' && entry.account === account, 'pairing_not_found', 'This code is over; start again', 404);
    return save(storage, { ...entry, confirm });
  },
  'pair-get': (storage, _args, now) => current(storage, now),
  'pair-decide': async (storage, { account, result }, now) => {
    const entry = await current(storage, now);
    assert(entry && entry.account === account, 'pairing_not_found', 'This code is over; start again', 404);
    assert(entry.status === 'read' || (UNDECIDED.includes(entry.status) && result.status === 'denied'), 'already_decided', `This pairing is already ${entry.status}`, 409);
    return save(storage, { ...entry, ...result });
  }
};
