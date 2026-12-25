import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { grantorNeed } from '../services/grantors.js';
import { recentlySignedIn, REVERIFY_MINUTES } from '../auth/reverify.js';
import { confirmationReason, enrollmentPrice, readTicket } from './enrollments.js';
import { MINUTE } from '../utils/time.js';

const WINDOW_MS = REVERIFY_MINUTES * MINUTE;

/**
 * Can this session confirm it is the owner, and how (^confirm-status)? Reading it asks no gate and
 * notifies nobody, unlike POST /api/v1/session/reverify. `status`:
 *
 * - confirmed: a recent sign-in or confirmation counts, until `confirmed_until` (ms; null: no limit)
 * - sign_in_again: a Google or GitHub session, whose proof is signing in again
 * - ask_gate: one of `gates` can confirm this browser
 * - sign_in_here: this device confirms with a Google or GitHub sign-in (POST …/reverify { session_token })
 * - other_browser: nothing here can, but `ways` lead into the account from another browser
 * - waiting: only a first passkey that has not started (`first_passkey.active_at`)
 * - add_passkey: nothing at all yet; a first passkey may be added, and waits 72 hours
 *
 * `sign_in` says a device may confirm that way, also when a gate could be asked.
 */
export async function confirmation(env, auth, now = Date.now()) {
  const device = auth.kind === 'device' ? auth.device.payload : null;
  const { gates, first_passkey, ways, sign_in_gated } = await rpc(env.ACCOUNTS, auth.account, 'confirmation-status', { device_id: device?.sub ?? null });
  const confirmed = recentlySignedIn(auth, now);
  const until = !confirmed ? null : device ? auth.device.signed_in_at + WINDOW_MS : auth.kind === 'clerk' ? now + WINDOW_MS - auth.factor_age_minutes * MINUTE : null;
  const anyWay = ways.google_or_github || ways.recovery_codes_left > 0 || !!ways.recovery_email;
  const sign_in = !!device && !!env.CLERK_SECRET_KEY && ways.google_or_github && !sign_in_gated;
  const status = confirmed ? 'confirmed' : auth.kind === 'clerk' ? 'sign_in_again' : gates.length ? 'ask_gate' : sign_in ? 'sign_in_here' : anyWay ? 'other_browser' : first_passkey ? 'waiting' : 'add_passkey';
  return { status, confirmed_until: until, max_age_minutes: REVERIFY_MINUTES, gates, sign_in, first_passkey, ways };
}

/** GET /api/v1/session/confirmation: can this browser confirm it is you, before anything needs it? */
export async function sessionConfirmation(env, auth) {
  return { account: auth.account, ...await confirmation(env, auth) };
}

/**
 * POST /api/v1/enrollments/readiness: what approving this request still needs (^approve-readiness),
 * with the owner's edits to it. It answers from the rules POST /api/v1/enrollments/approve applies,
 * which stays the control: this only lets the page say them first.
 */
export async function approvalReadiness(request, env, auth) {
  const price = await enrollmentPrice(request, env);
  const body = await readJson(request, 65536);
  const data = await readTicket(env, body.request);
  const prior = await rpc(env.ENROLLMENTS, data.id, 'get');
  assert(prior.status === 'pending', 'already_decided', `This enrollment was already ${prior.status}`, 409);
  const reason = confirmationReason(data, body);
  const [sites, account, confirm] = await Promise.all([
    rpc(env.REGISTRY, 'global', 'get-many', { names: body.aud ?? data.aud }).then(found => ({ records: Object.values(found) }), error => ({ records: [], unknown: error.message })),
    rpc(env.ACCOUNTS, auth.account, 'account'),
    reason ? confirmation(env, auth) : null
  ]);
  const balance = account.balance_microdollars;
  const needs = [
    data.requested_account && data.requested_account !== auth.account ? { need: 'account', account: data.requested_account } : null,
    sites.unknown ? { need: 'sites', message: sites.unknown } : null,
    grantorNeed(sites.records, auth.account),
    balance < price ? { need: 'credit', short_microdollars: price - balance } : null,
    confirm && confirm.status !== 'confirmed' ? { need: 'confirmation' } : null
  ].filter(Boolean);
  return { ready: !needs.length, needs, account: auth.account, price_microdollars: price, balance_microdollars: balance, expires_at: data.exp, confirmation: confirm };
}
