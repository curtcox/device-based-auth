/**
 * Identity gates (^mp-identity-gate, spec/identity-checks.md): people the owner chose say whether
 * it is really the owner who asks. The members are a circle's (circle-gates.js); what differs is
 * here: the question, the signed receipt that a "yes" needs, and how long a check counts.
 */
import { ApiError, assert } from '../utils/errors.js';
import { MINUTE } from '../utils/time.js';
import { noticeText } from '../services/push.js';
import { sha256b64u } from '../../packages/verify/src/jose.js';
import { identityQuestionDigest, verifyIdentityReceipt } from '../../packages/verify/src/identity-check.js';
import { kindOf } from './circle-people.js';

/** How long after it was made a check still counts (IDENTITY_CHECK_TTL, in milliseconds). */
const CHECK_TTL_MS = 10 * MINUTE;
/** Why a confirmer refuses. */
const REASONS = Object.freeze(['not_them', 'wrong']);
/** `by` of a request refused because a check ran out before everything else had approved. */
const EXPIRED = 'identity_check_expired';

/** What a confirmer of one entry is asked about `person`, with the digest their receipt signs. */
export async function identityCheckOf(req, entry, gateId, person) {
  const slot = req.entries[entry].gates.find(g => g.id === gateId);
  const question = {
    request: req.id, entry, binding: await sha256b64u([req.key, gateId, slot.policy_version].join('\n')), person, purpose: req.purpose,
    action: req.action, resource: req.resource, audience: req.audience, device_name: req.device_name, words: req.words
  };
  return { question, request_sha256: await identityQuestionDigest(question) };
}

/**
 * What a member's answer to an identity question brings, checked as far as their own account can:
 * for a "yes" the receipt, signed by the device that sends it; for a "no" the reason.
 * @param {object} body the answer
 * @param {object} invite the invite as stored on the member's account
 * @param {{ device?: { payload: object } }} auth
 */
export async function readIdentityAnswer({ decision, receipt, reason }, invite, auth) {
  if (decision === 'deny') {
    assert(reason === undefined || REASONS.includes(reason), 'invalid_answer', `reason must be one of ${REASONS.join(', ')}`);
    return { reason: reason ?? 'wrong' };
  }
  assert(typeof receipt === 'string' && receipt, 'receipt_required', 'To say "it is them", send the receipt your device signed after you checked (spec/identity-checks.md)');
  assert(auth.device, 'receipt_needs_device', 'A receipt is signed by a device: sign in with one, or answer from an app or command line that has a device key', 403);
  const { request_sha256: digest } = invite.identity_check;
  try { return { check: { ...await verifyIdentityReceipt(receipt, { credential: auth.device.payload, request: invite.request, digest }), digest, receipt_sha256: await sha256b64u(receipt) } }; }
  catch (error) { throw new ApiError(400, 'invalid_receipt', `The receipt was refused: ${error.message}`, { detail: error.code }); }
}

/** The check a "yes" rests on, held on the asking account against its own request and member list. */
export async function acceptCheck(req, { entry, gate, answerer, check }, now) {
  assert(check, 'receipt_required', 'This gate takes a "yes" only with a receipt', 400);
  const { request_sha256 } = await identityCheckOf(req, entry, gate.id, answerer.asker);
  assert(check.digest === request_sha256, 'invalid_receipt', 'The receipt is about a request that said something else', 400, { detail: 'wrong_request' });
  assert(check.method !== 'in_person' || kindOf(gate.members.find(m => m.account === answerer.account)) !== 'agent', 'agent_not_in_person', 'A software agent cannot have met them in person', 403);
  const waits = Math.max(0, ...req.entries.map(e => e.not_before ?? 0));
  assert(waits <= now + CHECK_TTL_MS, 'identity_check_too_early', 'This request still has to wait longer than a check counts (ten minutes); check nearer its end', 409, { not_before: waits, confirm_from: waits - CHECK_TTL_MS });
  return { method: check.method, at: check.at };
}

const ranOut = (member, now) => !!member.checked && member.checked.at * 1000 <= now - CHECK_TTL_MS;

/** The confirmations of a gate that still count: whoever's check ran out may check again. */
export const liveChecks = (approvals, now) => approvals.filter(a => !ranOut(a, now));

/** The entries that rest on a check too old by now. */
export const staleEntries = (req, now) => req.entries.filter(e => e.answer?.approvers?.some(a => ranOut(a, now)));

/** Refuse a request whose checks ran out before the rest had approved. */
export function expireChecks(req, stale, now) {
  req.outcome = 'deny'; req.settled_at = now; req.by_timeout = false;
  for (const entry of stale) { entry.outcome = 'deny'; entry.by = EXPIRED; }
}

/** Was this request refused only because a check ran out? Then asking again opens a new one. */
export const checksExpired = req => req.outcome === 'deny' && req.entries.some(e => e.by === EXPIRED);

/** How long an approval may be kept for others to arrive, at most `until`: not longer than its checks count. */
export const checksHoldUntil = (req, until) => Math.min(until, ...req.entries.flatMap(e => e.answer?.approvers ?? []).filter(a => a.checked).map(a => a.checked.at * 1000 + CHECK_TTL_MS));

/** What was asked, as the owner's notices say it. */
const asked = req => `${noticeText(req.action, 120)}${req.resource ? ` on ${noticeText(req.resource, 120)}` : ''} at ${noticeText(req.audience)}${req.device_name ? `, from ${noticeText(req.device_name)}` : ''}`;

/** The security notice for the owner when somebody they chose confirms that it is them. */
export const confirmedNotice = (req, method, who) => ({
  title: `${noticeText(who, 80)} confirmed it is you`,
  body: `They say they checked ${method === 'in_person' ? 'in person' : 'on a call they placed'} that it is you who wants to ${asked(req)}. If you did not ask for it, someone may be using that device or your account: revoke it.`,
  path: '#devices', tag: `identity-${req.id}`
});

/** The security notice for the owner when somebody they chose says that it is not them. */
export const refusalNotice = (req, reason) => ({
  title: reason === 'not_them' ? 'Someone you chose says it is not you' : 'Someone you chose says something is wrong',
  body: `They were asked whether it is really you who wants to ${asked(req)}, and refused. The request was stopped. If you did not ask for it, someone may be using that device or your account: revoke it.`,
  path: '#devices', tag: `identity-${req.id}`
});
