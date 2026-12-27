/**
 * The gate request engine (task B7, done/additional_gates.md): one `gatereq:<id>` row per thing
 * waiting for gates to say yes (an online decision, a sign-in, a confirmation, a settings change),
 * its entries, answers and approval links. The gate registry it reads is in gates.js.
 *
 * Outcomes are decided lazily, whenever a request is read: an entry is settled by its first
 * answer, or at its deadline by its `on_timeout`. No alarm is needed for correctness; the
 * account's alarm only prunes rows whose time is over.
 */
import { assert, ApiError } from '../utils/errors.js';
import { randomId } from '../utils/ids.js';
import { b64u } from '../../packages/verify/src/jose.js';
import { signToken } from '../auth/tokens.js';
import { unseal } from '../services/sealing.js';
import { matchStep } from '../services/totp.js';
import { verifyAssertion, answerChallenge, rpIdFor, WebAuthnError } from '../services/webauthn.js';
import { verifyDigitalCredential, digitalCredentialRequest, DigitalCredentialError } from '../services/digital-credentials.js';
import { mayApprove } from './circle-gates.js';
import { approvalsMeet, hasChosenMembers, kindOf } from './circle-people.js';
import { acceptCheck, checksExpired, expireChecks, liveChecks, staleEntries } from './identity-checks.js';
import { ownerMayVote, votingPasskey } from './circle-owner-vote.js';
import { castVote, countsVotes, countVotes } from './circle-votes.js';
import { openingRule } from './how-passed.js';
import { OWNER_GATE, VENDOR_KINDS, FACTOR_KINDS, gateKey, gateActive, loadGates } from './gates.js';
import { GATE_LIMITS } from '../../packages/verify/src/grants.js';
import { MINUTE } from '../utils/time.js';
import { drawWords } from '../utils/word-code.js';

/** Wrong codes or assertions per gate per 15 minutes before it refuses for a while (guessing). */
const FACTOR_FAILURES = 5;
const LINK_PREFIX = 'dbag_';
/** An approval for a grant with gates_reuse_s 0 must be used within this long. */
export const APPROVED_TTL_MS = 5 * MINUTE;
/** New gate requests per (requesting device, gate) per hour (push-fatigue guard, plan §8). */
export const GATE_REQUESTS_PER_HOUR = 10;
/** Seconds a caller should wait before asking again about a pending request. */
export const RETRY_AFTER_S = 2;
// A gate that can still answer. `failed` and `unpaid` gates were not notified, but their approver
// can still answer from the dashboard; `deleted` and `self` gates never can.
const ANSWERABLE = new Set(['sent', 'failed', 'unpaid']);

export const requestKey = id => `gatereq:${id}`;

/** When the last entry of a request runs out. */
export const lastDeadline = req => Math.max(...req.entries.map(e => e.deadline));

// Requests where a person waits to be let in (a sign-in, the dashboard gate, re-verifying a
// dashboard device): the number is shown only where they wait, and approvers elsewhere type it.
const SIGN_IN_LIKE = new Set(['sign_in', 'dashboard', 'reverify', 'recover']);

/** The signed link token for one request (HMAC; it routes itself to the account). */
async function linkToken(env, account, req) {
  const exp = Math.ceil(lastDeadline(req) / 1000) + 60;
  return signToken(LINK_PREFIX, { a: account, r: req.id, exp }, env.TOKEN_SIGNING_KEY);
}

/** A link to the approval page for one request. */
export async function approvalLink(env, account, req) {
  return `${env.APP_ORIGIN}/gate.html#${await linkToken(env, account, req)}`;
}

/** Where a webhook gate sends a late answer for one request. */
export async function callbackUrl(env, account, req) {
  return `${env.APP_ORIGIN}/api/v1/gate-links/${await linkToken(env, account, req)}/callback`;
}

/** Vendor gates DBA has to start a push for. */
export const vendorTargets = req => req.entries.flatMap((e, i) => e.gates.filter(g => VENDOR_KINDS.includes(g.kind) && g.state === 'sent' && !g.push).map(g => ({ entry: i, gate: g.id })));

/** Webhook gates DBA has to post this request to. */
export const webhookTargets = req => req.entries.flatMap((e, i) => e.gates.filter(g => g.kind === 'webhook' && g.state === 'sent').map(g => ({ entry: i, gate: g.id })));

/** Does a request have gates answered on the approval page? */
export const hasFactorGates = req => req.entries.some(e => e.gates.some(g => FACTOR_KINDS.includes(g.kind) && g.state !== 'deleted'));

/** Requests are matched to the grant's gates exactly: a different gate list needs its own approval. */
export function gateSignature(candidate) {
  return JSON.stringify({ gates: candidate.gates, fail_open: candidate.fail_open !== false, ...(candidate.circle_binding ? { circle_binding: candidate.circle_binding } : {}) });
}

/** How one entry stands now: { outcome: 'allow' | 'deny', by } or null while it waits. */
function entryOutcome(entry, now, failOpen = true) {
  if (entry.not_before && entry.answer?.decision === 'allow' && !entry.gates.some(g => g.id === entry.answer.gate && ANSWERABLE.has(g.state))) return { outcome: 'deny', by: 'no_gate' };
  if (entry.answer?.decision === 'allow' && now < (entry.not_before || 0)) return null;
  if (entry.answer) return { outcome: entry.answer.decision, by: 'answer' };
  // No gate left to answer (deleted, or the requesting device itself): nothing to wait for, so it
  // denies at once even when it would allow on timeout (plan §2).
  if (!entry.gates.some(g => ANSWERABLE.has(g.state))) return { outcome: 'deny', by: 'no_gate' };
  if (now < entry.deadline) return null;
  if (entry.on_timeout === 'allow') return failOpen ? { outcome: 'allow', by: 'timeout' } : { outcome: 'deny', by: 'by_timeout_refused' };
  return { outcome: 'deny', by: 'timeout' };
}

/** The code of a refused request: `otherwise`, unless it was refused for a reason of its own. */
export const refusalCode = (req, otherwise = 'gate_denied') => req.entries.find(e => e.by === 'by_timeout_refused' || e.by === 'identity_check_expired')?.by ?? otherwise;

/**
 * When a request row stops mattering: an unused approval's end; a denial's last deadline (a
 * denial stands that long); and for one still unsettled, a while after its last deadline, so the
 * site's next retry finds it and settles it (an allow by timeout is only seen that way).
 */
export function requestUntil(req) {
  if (req.outcome === 'allow') return req.approved_until;
  const last = lastDeadline(req);
  return req.outcome ? last : last + APPROVED_TTL_MS;
}

/** Mark the gates of an entry that are gone, and count the votes of its circles. Returns whether it changed. */
function refreshEntry(entry, gates, now) {
  let changed = false;
  for (const g of entry.gates) {
    if ((!entry.answer || entry.not_before) && g.state !== 'deleted' && !gateActive(gates.get(g.id))) { g.state = 'deleted'; changed = true; }
  }
  return countVotes(entry, gates, { now, answerable: g => ANSWERABLE.has(g.state), publicMember }) || changed;
}

/**
 * Bring a request up to date: mark gates deleted since it was made, and settle it when every
 * entry allows or any entry denies. Returns { changed, settled } (settled: it settled just now).
 */
export async function refreshRequest(tx, req, now) {
  if (req.outcome === 'deny') return { changed: false, settled: false };
  let changed = false;
  const gates = await loadGates(tx, req.entries.flatMap(e => e.gates.map(g => g.id)));
  if (req.entries.some(e => e.gates.some(g => hasChosenMembers(g) && (!gateActive(gates.get(g.id)) || g.policy_version !== (gates.get(g.id).policy_version ?? 1))))) {
    req.outcome = 'deny'; req.settled_at = now; req.by_timeout = false;
    for (const e of req.entries) { e.outcome = 'deny'; e.by = 'circle_changed'; }
    return { changed: true, settled: true };
  }
  if (req.outcome) return { changed: false, settled: false };
  for (const entry of req.entries) if (refreshEntry(entry, gates, now)) changed = true;
  const outcomes = req.entries.map(e => entryOutcome(e, now, req.fail_open));
  for (const [i, o] of outcomes.entries()) if (o && !req.entries[i].outcome) { req.entries[i].outcome = o.outcome; req.entries[i].by = o.by; changed = true; }
  const denied = outcomes.some(o => o?.outcome === 'deny');
  const allowed = outcomes.every(o => o?.outcome === 'allow');
  if (!denied && !allowed) return { changed, settled: false };
  const stale = allowed ? staleEntries(req, now) : [];
  if (stale.length) { expireChecks(req, stale, now); return { changed: true, settled: true }; }
  req.outcome = denied ? 'deny' : 'allow';
  req.settled_at = now;
  req.by_timeout = req.entries.some(e => e.by === 'timeout');
  if (allowed) req.approved_until = now + (req.reuse_s ? req.reuse_s * 1000 : APPROVED_TTL_MS);
  return { changed: true, settled: true };
}

/**
 * What makes two requests the same thing to approve: an online decision's credential, action,
 * resource and audience, or a sign-in's site and requester, plus the exact gate list.
 */
function requestKeyFor({ purpose = 'authorize', cid, action, resource, audience, requester, signature, http }) {
  return purpose === 'sign_in' || purpose === 'dashboard' || purpose === 'settings' || purpose === 'reverify' || purpose === 'recover' || purpose === 'change'
    ? [purpose, audience, requester, signature].join('\n')
    // A request bound to its HTTP digest (FK3) matches only the same method, URL and body.
    : ['authorize', cid, action, resource ?? '', audience, signature, ...(http ? [http.method, http.url, http.body_sha256] : [])].join('\n');
}

/**
 * Is `next` at least as strict as `current` (both sign-in gate entry lists, or null)? Every
 * current entry must be matched by a next entry whose gates are among its gates (fewer gates that
 * may answer is stricter) and that does not allow on timeout where the current one denies.
 * Anything else loosens the list, which needs the current gates' approval (plan §3.3).

/** The request `id`, or 404 once it has ended. */
export async function liveRequest(tx, id, now) {
  const req = await tx.get(requestKey(id));
  assert(req && requestUntil(req) > now, 'not_found', 'Gate request not found or expired', 404);
  return req;
}

/** The live request for this subject and gate list, if any. */
export async function findRequest(tx, subject, now) {
  const key = requestKeyFor(subject);
  for (const req of (await tx.list({ prefix: 'gatereq:' })).values()) {
    if (req.key === key && requestUntil(req) > now && !checksExpired(req)) return req;
  }
  return null;
}

/** What tells an extra requirement's request (extra-gates.js) from the grant's own. */
export const extraSignature = requirement => `extra:${JSON.stringify(requirement)}`;

/** Every live extra request for this subject, whoever's question opened it. */
export async function liveExtras(tx, subject, now) {
  return [...(await tx.list({ prefix: 'gatereq:' })).values()].filter(req => req.extra && requestUntil(req) > now && req.key === requestKeyFor({ ...subject, signature: extraSignature(req.extra) }));
}

/**
 * Build a new request for a candidate grant's gates. `delivery(gate)` says whether DBA could
 * reach the gate ('sent' or 'failed'); `paid` false marks every gate 'unpaid' (DBA sends nothing,
 * plan §2: an entry then waits for its timeout).
 */
export function newRequest({ cred, purpose = 'authorize', cid, action, resource, audience, requester, http = null, change = null, extra = null, payer = null, candidate, gates, now, delivery }) {
  const signature = extra ? extraSignature(extra) : gateSignature(candidate);
  const entries = candidate.gates.map(original => {
    const minWait = Math.max(original.min_wait_s || 0, ...original.any.map(id => hasChosenMembers(gates.get(id)) ? gates.get(id).min_wait_s : 0));
    const circle = original.any.some(id => hasChosenMembers(gates.get(id)));
    // A grant's wait over a day is for webhook gates only (checked at issuance); one whose gates
    // changed kind since still waits at most a day. (Confirmations and enrollments have their own
    // approval windows, up to 96 hours.)
    const webhooks = original.any.every(id => gates.get(id)?.kind === 'webhook');
    const longest = purpose !== 'authorize' ? Infinity : webhooks ? GATE_LIMITS.maxWebhookTimeout : GATE_LIMITS.maxTimeout;
    const entry = { ...original, ...(circle ? { on_timeout: 'deny' } : {}), min_wait_s: minWait, timeout_s: Math.min(Math.max(original.timeout_s, minWait), Math.max(longest, minWait)) };
    return ({
    any: entry.any, timeout_s: entry.timeout_s, on_timeout: entry.on_timeout, deadline: now + entry.timeout_s * 1000,
    ...(entry.min_wait_s ? { min_wait_s: entry.min_wait_s, not_before: now + entry.min_wait_s * 1000 } : {}),
    gates: entry.any.map(id => {
      const gate = gates.get(id);
      if (!gateActive(gate)) return { id, kind: gate?.kind ?? null, state: 'deleted' };
      if (gate.kind === 'dba-device' && gate.device_id === cred.device_id) return { id, kind: gate.kind, state: 'self' };
      return { id, kind: gate.kind, state: delivery(gate), rule: openingRule(gate), ...(hasChosenMembers(gate) ? { policy_version: gate.policy_version ?? 1, ...(gate.on_deny === 'vote' ? { on_deny: 'vote' } : {}), ...(ownerMayVote(gate, purpose) ? { owner_votes: true, approvals: [], ...(gate.on_deny === 'vote' ? { refusals: [] } : {}) } : {}) } : {}) };
    }),
    answer: null, outcome: null
    });
  });
  return {
    id: randomId('gtr', 16), purpose, step_up: !!candidate.step_up, cid: cid ?? null, device_id: cred.device_id ?? null, device_name: cred.device?.name ?? null,
    action, resource: resource ?? null, audience, signature, fail_open: candidate.fail_open !== false,
    key: requestKeyFor({ purpose, cid, action, resource, audience, requester, http, signature }),
    ...(http ? { http } : {}), ...(change ? { change } : {}), ...(extra ? { extra, payer } : {}),
    // What the one who asks and an identity gate's members compare out loud (identity-checks.js).
    ...(entries.some(e => e.gates.some(g => g.kind === 'identity')) ? { words: drawWords() } : {}),
    reuse_s: entries.some(e => e.gates.some(hasChosenMembers)) ? 0 : candidate.gates_reuse_s || 0, entries, number: String(10 + Math.floor(Math.random() * 90)), created_at: now, outcome: null,
    // Security-key answers sign a challenge made from the request, entry, decision and this salt.
    salt: b64u(crypto.getRandomValues(new Uint8Array(16)))
  };
}

/** The distinct gates DBA contacts for a request (each is charged, plan §9). */
export function contactedGates(req) {
  return [...new Set(req.entries.flatMap(e => e.gates.filter(g => g.state === 'sent' || g.state === 'failed').map(g => g.id)))];
}

/** A request as clients see it. */
export function visibleRequest(req, now) {
  return {
    id: req.id, purpose: req.purpose, cid: req.cid, device_id: req.device_id, device_name: req.device_name,
    audience: req.audience, action: req.action, resource: req.resource, created_at: req.created_at, ...(req.http ? { http: req.http } : {}), ...(req.change ? { change: req.change } : {}), ...(req.extra ? { extra: true } : {}), ...(req.words ? { words: req.words } : {}),
    // A sign-in's number is shown only where the sign-in waits; approvers type it (number matching).
    ...(SIGN_IN_LIKE.has(req.purpose) ? {} : { number: req.number }),
    status: req.outcome === 'allow' ? 'allowed' : req.outcome === 'deny' ? 'denied' : 'pending',
    by_timeout: req.by_timeout ?? false,
    entries: req.entries.map(e => ({
      any: e.any, timeout_s: e.timeout_s, on_timeout: e.on_timeout, deadline: e.deadline, expires_in: Math.max(0, Math.ceil((e.deadline - now) / 1000)),
      ...(e.not_before ? { min_wait_s: e.min_wait_s, not_before: e.not_before, wait_remaining_s: Math.max(0, Math.ceil((e.not_before - now) / 1000)) } : {}),
      gates: e.gates.map(g => ({ id: g.id, kind: g.kind, delivery: g.state, ...(g.owner_votes ? { owner_votes: true } : {}), ...(g.approvals ? { approvals: g.approvals.map(publicMember) } : {}), ...(countsVotes(g) ? { on_deny: 'vote', refusals: (g.refusals ?? []).map(publicMember) } : {}) })), outcome: e.outcome, by: e.by ?? null,
      answer: e.answer ? { gate: e.answer.gate, decision: e.answer.decision, at: e.answer.at, ...(e.answer.member ? { member: e.answer.member } : {}), ...(e.answer.approvers ? { approvers: e.answer.approvers } : {}), ...(e.answer.refusals ? { refusals: e.answer.refusals } : {}), ...(e.answer.reason ? { reason: e.answer.reason } : {}), ...(e.answer.issuer ? { issuer: e.answer.issuer, doctype: e.answer.doctype } : {}) } : null
    }))
  };
}

/**
 * Add answer_as to a request shown to a device: per entry still waiting, the device's own gates
 * that may answer it ([{ entry, gate }]). `mine` is the set of the device's gate ids.
 */
export function withAnswerAs(visible, mine) {
  const answerAs = visible.status !== 'pending' ? [] : visible.entries.flatMap((e, entry) => e.answer || e.outcome || e.expires_in <= 0 ? [] : e.gates.filter(g => mine.has(g.id) && ANSWERABLE.has(g.delivery)).map(g => ({ entry, gate: g.id })));
  return { ...visible, answer_as: answerAs };
}

/** The index of the entry this answer is for: one the gate may still answer. */
function answerableEntry(req, { entryIndex, gateId, decision }, now) {
  const named = req.entries.filter((e, i) => (entryIndex === undefined || entryIndex === i) && e.gates.some(g => g.id === gateId && ANSWERABLE.has(g.state)));
  assert(named.length, 'not_a_gate', `Gate ${gateId} cannot answer ${entryIndex === undefined ? 'this request' : `entry ${entryIndex}`}`, 403);
  // While an approved entry waits out its time, a refusal still counts, and so does every vote.
  const reopens = x => x.answer.decision === 'allow' && now < (x.not_before || 0) && (decision === 'deny' || countsVotes(x.gates.find(g => g.id === gateId)));
  // "It is not them" counts until the whole request settles, also after enough others said it is.
  const disputed = x => decision === 'deny' && x.outcome === 'allow' && x.gates.some(g => g.id === gateId && g.kind === 'identity');
  const e = named.find(x => (disputed(x) || ((!x.answer || reopens(x)) && !x.outcome)) && now < x.deadline);
  assert(e || !named.some(x => !x.answer && now >= x.deadline), 'expired', 'This request is no longer waiting for an answer', 410);
  assert(e && !req.outcome, 'request_settled', req.outcome ? `This request has already been ${req.outcome === 'allow' ? 'allowed' : 'denied'}` : 'This request has the approvals it needs and waits out its time', 409);
  return req.entries.indexOf(e);
}

/**
 * The gate's own device answers, whether it holds dba:approvals:answer or is a dashboard device
 * (which the Worker sees as the owner); either way it answers as that device, number and all.
 */
function gateDevice(gate, { kind, device_id }) {
  assert((kind === 'device' || kind === 'owner') && device_id && device_id === gate.device_id, 'not_the_gate', `Only device ${gate.device_id} answers for gate ${gate.id}`, 403);
  return { kind: 'device', device_id };
}

/** A circle's member must still share, and their approval role must have come into force. */
function requireCircleMember(gate, account, decision, now) {
  const member = gate.members.find(m => m.account === account && m.sharing && m.receiving !== false);
  assert(member, 'not_a_member', 'This circle no longer shares requests with this person', 403);
  // Where refusals are votes, one is worth as much as an approval and waits for the same role.
  assert((decision === 'deny' && gate.on_deny !== 'vote') || mayApprove(member, now), 'approval_not_active', 'This new approval role is still waiting', 403);
}

/** Who may answer for a gate that is neither a factor nor a device: the owner, a service, a vendor or a member. */
function requireAnswerer(gate, answerer, decision, now) {
  if (gate.kind === 'owner') {
    assert(answerer.kind === 'owner', 'not_the_gate', 'Only the account owner (a signed-in browser or dashboard device) answers for the owner gate', 403);
  } else if (VENDOR_KINDS.includes(gate.kind)) {
    assert(answerer.kind === 'vendor' && answerer.gate === gate.id, 'not_the_gate', `Gate ${gate.id} is answered by ${gate.kind === 'duo' ? 'Duo' : 'Okta Verify'}, as DBA polls it`, 403);
  } else if (gate.kind === 'webhook') {
    assert(answerer.kind === 'webhook' && answerer.gate === gate.id, 'not_the_gate', `Only the service behind gate ${gate.id} answers for it`, 403);
  } else {
    assert(gate.kind === 'group' || hasChosenMembers(gate), 'not_the_gate', `Gate ${gate.id} (${gate.kind}) cannot be answered this way`, 403);
    assert(answerer.kind === 'member', 'not_the_gate', gate.owner_votes && answerer.kind === 'owner' ? 'Your own vote does not count for this request: it asks who you are, so only the others in your circle answer it' : `Gate ${gate.id} is answered by members of its group, from their own accounts`, 403);
    if (hasChosenMembers(gate)) requireCircleMember(gate, answerer.account, decision, now);
  }
}

/** What an answer to a waiting sign-in needs beyond its gate. */
function checkSignInAnswer(req, e, decision, answerer, proof) {
  // Allow-on-timeout entries are never answered by the person signing in (plan §2): there,
  // silence is theirs to choose, so only another approver's answer counts.
  assert(!(answerer.kind === 'owner' && e.on_timeout === 'allow'), 'not_inline', 'This approval waits for someone else (it allows on timeout); answer it from the approval link or the approving device', 403);
  // Number matching against push fatigue: an approver elsewhere types the number the sign-in page shows.
  assert(decision === 'deny' || answerer.kind === 'owner' || answerer.kind === 'webhook' || String(proof?.number ?? '') === req.number, 'wrong_number', 'Enter the two-digit number shown on the sign-in page', 403);
}

/**
 * Record one answer. `answerer` is { kind: 'owner' | 'device', device_id } as authenticated by
 * the Worker; `evidence` is a webhook gate's, already checked. Returns the updated request. The first answer settles an entry; a request that has
 * settled, or an entry past its deadline, takes no more answers.
 */
export async function answerRequest(tx, req, { entry: entryIndex, gate: gateId, decision, answerer, proof, evidence }, now, factors = {}) {
  assert(decision === 'allow' || decision === 'deny', 'invalid_answer', 'decision must be "allow" or "deny"');
  await refreshRequest(tx, req, now);
  const index = answerableEntry(req, { entryIndex, gateId, decision }, now);
  const e = req.entries[index];
  const gate = gateId === 'owner' ? OWNER_GATE : await tx.get(gateKey(gateId));
  assert(gate, 'not_a_gate', `Gate ${gateId} no longer exists`, 403);
  const slot = e.gates.find(g => g.id === gateId);
  if (slot.owner_votes && answerer.kind === 'owner') return answerAsOwner(tx, req, { index, slot, gate, decision, answerer, proof }, now, factors);
  if (gate.kind === 'dba-device') answerer = gateDevice(gate, answerer);
  else if (!FACTOR_KINDS.includes(gate.kind)) requireAnswerer(gate, answerer, decision, now);
  // The factor is the authentication: whoever holds the authenticator app, security key, or
  // digital credential answers, signed in or not (plan §4.3). Each wrong try counts against the gate.
  const factorResult = FACTOR_KINDS.includes(gate.kind) ? await checkFactor(tx, gate, { req, index, decision, proof }, now, factors) : null;
  if (SIGN_IN_LIKE.has(req.purpose)) checkSignInAnswer(req, e, decision, answerer, proof);
  if (gate.kind === 'group' || hasChosenMembers(gate)) return answerAsMember(tx, req, { e, index, gate, decision, answerer, proof }, now);
  // A device that asked may refuse its own request but never approve it.
  assert(decision === 'deny' || !answerer.device_id || answerer.device_id !== req.device_id, 'self_approval', 'A device cannot approve its own request; approve it from another device or a signed-in browser', 403);
  e.answer = { gate: gateId, decision, at: now, by: answerer.device_id ?? 'session', ...(factorResult?.issuer ? { issuer: factorResult.issuer, doctype: factorResult.doctype } : {}), ...(evidence ? { evidence } : {}) };
  await refreshRequest(tx, req, now);
  await tx.put(requestKey(req.id), req);
  return req;
}

/**
 * A member's answer to a group gate (todo/group_gate.md §4.3, G4). The Worker has checked that the
 * identity is linked to the answering account and is a live member of the group now; here: they
 * were invited, have not answered yet, and are not the owner when the gate excludes the owner.
 * Any deny settles the entry (a veto), unless the gate counts votes (circle-votes.js); n distinct
 * approvals allow it.
 */
async function answerAsMember(tx, req, { e, index, gate, decision, answerer, proof }, now) {
  const slot = e.gates.find(g => g.id === gate.id);
  assert(slot?.invites?.invitees.some(i => i.account === answerer.account && i.identity === answerer.identity), 'not_invited', 'You were not asked to approve this request', 403);
  assert(!gate.exclude_owner || !answerer.owner, 'not_the_gate', 'The account that asks cannot approve its own group gate', 403);
  const member = { identity: answerer.identity, provider: answerer.provider, subject: answerer.subject, display: answerer.display ?? {}, ...(hasChosenMembers(gate) ? { as: kindOf(gate.members.find(m => m.account === answerer.account)) } : {}), at: now };
  if (gate.kind === 'identity') {
    if (decision === 'allow') member.checked = await acceptCheck(req, { entry: index, gate, answerer, check: proof?.check }, now);
    slot.approvals = liveChecks(slot.approvals, now);
  }
  return recordMember(tx, req, { e, slot, gate, decision, member, reason: proof?.reason }, now);
}

/** The owner's own vote (circle-owner-vote.js): signed by a passkey, and never from the device that asks. */
async function answerAsOwner(tx, req, { index, slot, gate, decision, answerer, proof }, now, factors) {
  assert(decision === 'deny' || !answerer.device_id || answerer.device_id !== req.device_id, 'self_approval', 'A device cannot approve its own request; vote from another device or a signed-in browser', 403);
  await checkFactor(tx, await votingPasskey(tx, proof), { req, index, decision, proof, requireUV: true }, now, factors);
  const member = { identity: `dba:${factors.account}`, provider: 'dba', subject: factors.account, display: {}, owner: true, as: 'person', at: now };
  return recordMember(tx, req, { e: req.entries[index], slot, gate, decision, member }, now);
}

/** Count one person's answer to a group gate, and settle the entry when it decides it. */
async function recordMember(tx, req, { e, slot, gate, decision, member, reason }, now) {
  if (countsVotes(slot)) castVote(slot, member, decision);
  else if (decision === 'deny') Object.assign(e, { outcome: null, answer: { gate: gate.id, decision, at: now, by: 'member', member: publicMember(member), ...(reason ? { reason } : {}) } });
  else {
    assert(!slot.approvals.some(a => a.identity === member.identity), 'already_answered', 'You have already approved this request', 409);
    slot.approvals.push(member);
    if (approvalsMeet(gate, slot.approvals)) e.answer = { gate: gate.id, decision, at: now, by: 'member', approvers: slot.approvals.map(publicMember) };
  }
  await refreshRequest(tx, req, now);
  await tx.put(requestKey(req.id), req);
  return req;
}

/** A member as the asking account and audiences see them: the vendor identity, never an account id. */
const publicMember = m => ({ provider: m.provider, subject: m.subject, ...(m.display && Object.keys(m.display).length ? { display: m.display } : {}), ...(m.owner ? { owner: true } : {}), ...(m.as ? { as: m.as } : {}), ...(m.checked ? { checked: m.checked } : {}), at: m.at });

/** Check a TOTP code, security-key assertion, or digital-credential presentation for one answer. */
async function checkFactor(tx, gate, { req, index, decision, proof, requireUV = gate.user_verification === 'required' }, now, { env, account, failures }) {
  const key = `${gate.id}`;
  const recent = (failures?.get(key) || []).filter(at => at > now - 15 * MINUTE);
  assert(recent.length < FACTOR_FAILURES, 'too_many_attempts', 'Too many wrong answers for this gate; wait 15 minutes', 429);
  const wrong = (code, message) => { failures?.set(key, [...recent, now]); throw new ApiError(403, code, message); };
  if (gate.kind === 'totp') {
    // Each step is accepted once per gate: a code seen once (by a shoulder, a proxy) is spent.
    const step = await matchStep(await unseal(env, { account, gateId: gate.id }, gate.secret), String(proof?.totp?.code ?? ''), now, gate.last_step ?? -1);
    if (step === null) wrong('invalid_code', 'That code is not right, or was already used');
    gate.last_step = step;
    await tx.put(gateKey(gate.id), gate);
    return null;
  }
  if (gate.kind === 'digital_credential') {
    try {
      return await verifyDigitalCredential(proof?.digital_credential, { gate, requestId: req.id, entry: index, decision, salt: req.salt, origin: env.APP_ORIGIN, env, now });
    } catch (error) { if (error instanceof DigitalCredentialError) wrong('invalid_digital_credential', error.message); throw error; }
  }
  const challenge = await answerChallenge({ requestId: req.id, entry: index, decision, salt: req.salt });
  try {
    const result = await verifyAssertion(proof?.webauthn, { challenge, origin: env.APP_ORIGIN, rpId: rpIdFor(env.APP_ORIGIN), credential: gate.credential, requireUV });
    gate.credential.sign_count = result.sign_count;
  } catch (error) { if (error instanceof WebAuthnError) wrong('invalid_webauthn', error.message); throw error; }
  await tx.put(gateKey(gate.id), gate);
  return null;
}

/** What the approval page needs to offer factors: per entry, its security keys, digital-credential requests and challenge salt. */
export async function factorView(tx, req, env) {
  const gates = await loadGates(tx, req.entries.flatMap(e => e.gates.map(g => g.id)));
  const entries = await Promise.all(req.entries.map(async (e, entryIndex) => ({
    gates: await Promise.all(e.gates.filter(g => g.state !== 'deleted').map(async g => {
      const gate = gates.get(g.id);
      if (gate?.kind === 'digital_credential') {
        const allow = await digitalCredentialRequest({ gate, requestId: req.id, entry: entryIndex, decision: 'allow', salt: req.salt, origin: env.APP_ORIGIN });
        const deny = await digitalCredentialRequest({ gate, requestId: req.id, entry: entryIndex, decision: 'deny', salt: req.salt, origin: env.APP_ORIGIN });
        return { id: g.id, kind: g.kind, label: gate.label, doctype: gate.doctype, namespace: gate.namespace, claims: gate.claims, requests: { allow, deny } };
      }
      return { id: g.id, kind: g.kind, label: gate?.label ?? (g.id === 'owner' ? 'Account owner' : null), ...(gate?.kind === 'webauthn' && gate.credential ? { credential_id: gate.credential.credential_id, user_verification: gate.user_verification } : {}) };
    }))
  })));
  return { rp_id: rpIdFor(env.APP_ORIGIN), salt: req.salt, entries };
}
