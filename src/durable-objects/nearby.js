import { assert } from '../utils/errors.js';
import { PAIRING_LIMITS } from '../utils/limits.js';

/**
 * The new devices showing a code on one network (spec/pairing.md §1.1), kept by EnrollmentDO in an
 * object named by a keyed hash of the network. Each is on it with a number only its own screen
 * shows: who types that number has seen the screen, so strangers behind the same address (a cafe, a
 * mobile carrier) cannot take a device they can only see listed.
 */
const KEY = 'nearby';
const { nearby: LIMITS, codeMs, keepMs } = PAIRING_LIMITS;

async function read(storage, now) {
  const { waiting = [], misses = [] } = await storage.get(KEY) ?? {};
  return { waiting: waiting.filter(entry => now < entry.ends_at), misses: misses.filter(at => at > now - keepMs) };
}
async function save(storage, here, now) { await storage.put(KEY, here); await storage.setAlarm(now + keepMs); }

/** Four digits that no other device waiting here shows. */
function freeNumber(waiting) {
  const taken = new Set(waiting.map(entry => entry.number));
  for (;;) {
    const number = 1000 + crypto.getRandomValues(new Uint32Array(1))[0] % 9000;
    if (!taken.has(number)) return number;
  }
}

export const NEARBY_OPERATIONS = {
  /** List a new device; its number, or null when the list is full and only its code works. */
  'nearby-add': async (storage, { id, code, name }, now) => {
    const here = await read(storage, now);
    if (here.waiting.length >= LIMITS.devices) return { number: null };
    const number = freeNumber(here.waiting);
    await save(storage, { ...here, waiting: [...here.waiting, { id, code, name, number, ends_at: now + codeMs }] }, now);
    return { number };
  },
  /** What a signed-in device on this network may see: names, newest first. */
  'nearby-list': async (storage, _args, now) => ({ devices: (await read(storage, now)).waiting.map(({ name }) => ({ name })).reverse() }),
  /** The code of the device that shows this number. */
  'nearby-find': async (storage, { number }, now) => {
    const here = await read(storage, now);
    assert(here.misses.length < LIMITS.misses, 'pair_nearby_closed', 'Too many wrong numbers were tried on this network. Scan or type the code instead', 429);
    const found = here.waiting.find(entry => entry.number === number);
    if (!found) await save(storage, { ...here, misses: [...here.misses, now] }, now);
    assert(found, 'pair_number_wrong', 'No device waiting on this network shows that number. Use the one on its screen now, or its code', 404);
    return { code: found.code };
  },
  /** Its code was read, by whichever way: nobody else needs to see it. */
  'nearby-remove': async (storage, { id }, now) => {
    const here = await read(storage, now);
    const waiting = here.waiting.filter(entry => entry.id !== id);
    if (waiting.length < here.waiting.length) await save(storage, { ...here, waiting }, now);
    return { ok: true };
  }
};
