/**
 * Docs problem reports kept by SafetyDO (src/api/docs-feedback.js; todo/interactive_docs.md §5.7).
 * The cost-safety object already guards DBA's free paths, so it also caps this one: per caller
 * (a hash of day and address) and per day, with reports kept 90 days. Counts from earlier days
 * are deleted as soon as a new day's first report arrives, so no hash outlives its day.
 */
import { assert } from '../utils/errors.js';
import { DAY } from '../utils/time.js';

export const FEEDBACK_PER_CALLER_DAY = 5;
export const FEEDBACK_PER_DAY = 200;
export const FEEDBACK_KEEP_MS = 90 * DAY;
const PAGE = 100;
const reportKey = (at, id) => `fb:${String(at).padStart(14, '0')}:${id}`;

async function prune(storage, day, now) {
  for (const prefix of ['fbc:', 'fbd:']) {
    const old = [...(await storage.list({ prefix, end: `${prefix}${day}`, limit: 500 })).keys()];
    if (old.length) await storage.delete(old);
  }
  const expired = [...(await storage.list({ prefix: 'fb:', end: reportKey(now - FEEDBACK_KEEP_MS, ''), limit: 500 })).keys()];
  if (expired.length) await storage.delete(expired);
}

/**
 * Keep one report, inside the caps.
 * @param {DurableObjectStorage} storage
 * @param {{ report: object, caller: string, day: string }} args
 * @param {number} [now]
 */
export async function addFeedback(storage, { report, caller, day }, now = Date.now()) {
  return storage.transaction(async tx => {
    await prune(tx, day, now);
    const mine = (await tx.get(`fbc:${day}:${caller}`)) || 0;
    const all = (await tx.get(`fbd:${day}`)) || 0;
    assert(mine < FEEDBACK_PER_CALLER_DAY, 'rate_limited', `At most ${FEEDBACK_PER_CALLER_DAY} problem reports a day from one address`, 429);
    assert(all < FEEDBACK_PER_DAY, 'rate_limited', 'Today\'s problem reports are full; please try again tomorrow', 429);
    const id = crypto.randomUUID();
    await tx.put(`fbc:${day}:${caller}`, mine + 1);
    await tx.put(`fbd:${day}`, all + 1);
    await tx.put(reportKey(now, id), { id, received_at: now, ...report });
    return { id, kept_days: FEEDBACK_KEEP_MS / DAY };
  });
}

/**
 * Reports newest first, a page at a time.
 * @param {DurableObjectStorage} storage
 * @param {{ cursor?: string | null }} args cursor: the last page's next_cursor
 * @param {number} [now]
 */
export async function listFeedback(storage, { cursor } = {}, now = Date.now()) {
  assert(cursor == null || /^fb:\d{14}:[0-9a-f-]{36}$/.test(cursor), 'invalid_request', 'cursor is a next_cursor from an earlier page');
  const rows = [...(await storage.list({ prefix: 'fb:', start: reportKey(now - FEEDBACK_KEEP_MS, ''), ...(cursor ? { end: cursor } : {}), reverse: true, limit: PAGE + 1 })).entries()];
  const page = rows.slice(0, PAGE);
  return { items: page.map(([, value]) => value), next_cursor: rows.length > PAGE ? page.at(-1)[0] : null };
}
