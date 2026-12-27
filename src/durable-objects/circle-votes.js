/**
 * Counted votes (^mp-votes): in a circle whose `on_deny` is "vote", a refusal is one vote against
 * and not a veto. The entry is refused once `n` approvals can no longer be reached. The voters are
 * the members who were asked, may approve and still share; the request keeps who voted how.
 */
import { mayApprove } from './circle-gates.js';
import { assert } from '../utils/errors.js';

/** Does this gate of a request count votes? Set when the request opens: a change of rule ends the request. */
export const countsVotes = slot => slot?.on_deny === 'vote';

const voted = (list, identity) => list.some(m => m.identity === identity);

/** Record one member's vote. A refusal is final; an approval can become one until the request settles. */
export function castVote(slot, member, decision) {
  assert(!voted(slot.refusals, member.identity), 'already_answered', 'You have already refused this request, and a refusal is final', 409);
  assert(decision === 'deny' || !voted(slot.approvals, member.identity), 'already_answered', 'You have already approved this request', 409);
  if (decision === 'allow') { slot.approvals.push(member); return; }
  slot.approvals = slot.approvals.filter(m => m.identity !== member.identity);
  slot.refusals.push(member);
}

/** How many of those asked have not voted and still can. */
function undecided(slot, gate, now) {
  return slot.invites.invitees.filter(i => !voted(slot.approvals, i.identity) && !voted(slot.refusals, i.identity) &&
    gate.members.some(m => m.account === i.account && mayApprove(m, now))).length;
}

/**
 * The answer the votes now give one gate of an entry: an allow, a deny, or null while either is
 * possible. Where nobody refused but too few can be reached, another gate of the entry may still answer.
 */
function verdict(slot, gate, { now, others, publicMember }) {
  if (slot.approvals.length >= gate.n) return { gate: slot.id, decision: 'allow', at: slot.approvals[gate.n - 1].at, by: 'member', approvers: slot.approvals.map(publicMember) };
  if (slot.approvals.length + undecided(slot, gate, now) >= gate.n || (!slot.refusals.length && others)) return null;
  return { gate: slot.id, decision: 'deny', at: now, by: 'votes', refusals: slot.refusals.map(publicMember) };
}

/**
 * Bring an unsettled entry's answer up to date with the votes. Returns whether it changed.
 * @param {object} entry the request's entry
 * @param {Map<string, object>} gates the live gate rows
 * @param {{ now: number, answerable: (slot: object) => boolean, publicMember: (member: object) => object }} context
 */
export function countVotes(entry, gates, { now, answerable, publicMember }) {
  if (entry.outcome || entry.answer?.decision === 'deny') return false;
  let changed = false;
  for (const slot of entry.gates) {
    const gate = gates.get(slot.id);
    if (!countsVotes(slot) || !slot.invites || !gate) continue;
    const mine = entry.answer?.gate === slot.id;
    const next = verdict(slot, gate, { now, publicMember, others: entry.gates.some(g => g !== slot && answerable(g)) });
    // Another gate's allow, waiting out its time, falls only to a refusal.
    if (entry.answer && !mine && next?.decision !== 'deny') continue;
    if (JSON.stringify(next) === JSON.stringify(entry.answer)) continue;
    entry.answer = next; changed = true;
    if (next?.decision === 'deny') return true;
  }
  return changed;
}
