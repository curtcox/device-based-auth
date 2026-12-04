/**
 * Docs problem reports (todo/interactive_docs.md §5.7, STATUS B18 DX4). The runner's opt-in
 * **Report a problem** button posts exactly what it showed the reader: example id, failing step,
 * error code, kit version and an optional note. Free and unauthenticated, so it sits under the
 * cost-safety brake and the per-IP request limiter, and SafetyDO caps it per caller and per day.
 * No address is kept: the per-day cap counts a hash of (day, address), and yesterday's counts are
 * deleted on the next report. Reports are kept 90 days and listed only to the operator account.
 */
import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { sha256b64u } from '../../packages/verify/src/jose.js';

const MAX_BODY = 4096;
const FIELDS = ['example', 'step', 'error_code', 'kit', 'note'];
const EXAMPLE = /^(?:[a-z]+|x):example\/[a-z0-9-]{1,64}$/;

/**
 * Check a report and keep only its five members.
 * @param {string} text the request body
 * @returns {{ example: string, step: number | null, error_code: string | null, kit: string | null, note: string }}
 */
export function cleanReport(text) {
  let body;
  try { body = JSON.parse(text); } catch { assert(false, 'invalid_json', 'The body is not valid JSON'); }
  assert(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', 'The body must be a JSON object');
  const extra = Object.keys(body).filter(key => !FIELDS.includes(key));
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(typeof body.example === 'string' && EXAMPLE.test(body.example), 'invalid_request', 'example is an example id such as dba:example/whoami');
  assert(body.step == null || (Number.isInteger(body.step) && body.step >= 0 && body.step <= 1000), 'invalid_request', 'step is a whole number from 0 to 1000');
  assert(body.error_code == null || (typeof body.error_code === 'string' && /^[a-z0-9_]{1,64}$/.test(body.error_code)), 'invalid_request', 'error_code is up to 64 of a-z, 0-9 and _');
  assert(body.kit == null || (typeof body.kit === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(body.kit)), 'invalid_request', 'kit is a version string');
  assert(body.note == null || (typeof body.note === 'string' && body.note.length <= 500), 'invalid_request', 'note is at most 500 characters');
  return { example: body.example, step: body.step ?? null, error_code: body.error_code ?? null, kit: body.kit ?? null, note: body.note ?? '' };
}

/** POST: keep a report. GET: the operator's list of reports, newest first. */
export async function docsFeedback(request, env, auth) {
  if (request.method === 'GET') {
    assert(env.OPERATOR_ACCOUNT && auth?.account === env.OPERATOR_ACCOUNT, 'forbidden', 'Only the operator account reads docs problem reports', 403);
    return rpc(env.SAFETY, 'global', 'feedback-list', { cursor: new URL(request.url).searchParams.get('cursor') || null });
  }
  const report = cleanReport(await readText(request, MAX_BODY));
  const day = new Date().toISOString().slice(0, 10);
  const caller = await sha256b64u(`${day}:${request.headers.get('CF-Connecting-IP') || 'local'}`);
  return rpc(env.SAFETY, 'global', 'feedback-add', { report, caller, day });
}
