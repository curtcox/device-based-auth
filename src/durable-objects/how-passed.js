/**
 * How a gate request passed: the short form that tokens, confirmations and the audit log keep, and
 * the evidence an online decision gives the site that asked for it (^mp-decision-evidence,
 * spec/credential.md §8). Neither has labels, contact details, who was asked and did not answer,
 * or who voted against.
 */
import { countsVotes } from './circle-votes.js';
import { hasChosenMembers } from './circle-people.js';

/** Who approved a circle or group, by immutable id, so that a site can audit it (additional gates, decision 9). */
const approver = (a, evidence) => ({ provider: a.provider, subject: a.subject, ...(a.owner ? { owner: true } : {}), ...(evidence && a.as ? { as: a.as } : {}) });
const answering = entry => entry.answer ? entry.gates.find(g => g.id === entry.answer.gate) : undefined;

function entryPassed(entry, evidence) {
  const { answer } = entry;
  return {
    kind: answer ? answering(entry)?.kind ?? 'owner' : null, by: entry.by === 'timeout' ? 'timeout' : 'answer',
    ...(answer?.approvers ? { approvers: answer.approvers.map(a => approver(a, evidence)) } : {}),
    // Which trusted issuer backed a digital_credential gate (never the document or claim values).
    ...(answer?.issuer ? { issuer: answer.issuer } : {})
  };
}

/** How a settled allow passed, for tokens, confirmations and the audit log: [{ kind, by }] per entry. */
export const howPassed = req => req.entries.map(e => entryPassed(e, false));

/**
 * What a gate asks for, kept with a request when it opens: a circle that changes before the
 * decision ends the request, so this is also the rule the request is settled under.
 */
export function openingRule(gate) {
  if (hasChosenMembers(gate)) return { approvals: gate.n, on_deny: gate.on_deny ?? 'veto', people: gate.min_people ?? 0, owner_votes: gate.owner_votes === true, version: gate.policy_version ?? 1 };
  return { approvals: gate.kind === 'group' ? gate.n : 1 };
}

const seconds = ms => Math.floor(ms / 1000);

/** The rule the answering gate went by, with how many could vote where people were asked. */
function ruleOf(entry, slot) {
  const asked = slot.invites ? { of: slot.invites.invitees.length + (slot.owner_votes ? 1 : 0) } : {};
  return { ...slot.rule, ...asked, min_wait_s: entry.min_wait_s ?? 0 };
}

/** How the confirmers of an identity gate checked, and when (seconds): a check, not an approval. */
function checksOf(entry) {
  const checked = (entry.answer?.approvers ?? []).flatMap(a => a.checked ? [{ method: a.checked.method, at: a.checked.at }] : []);
  return checked.length ? { checked } : {};
}

/**
 * The evidence of an allowed online decision, one item per gate entry.
 * @param {object} req the settled request
 * @param {number[]} [met] the entry that meets each requirement of the audience's policy (holdToGatePolicy)
 */
export function decisionGates(req, met = []) {
  return req.entries.map((entry, index) => {
    const slot = answering(entry); const policy = met.indexOf(index);
    return {
      ...entryPassed(entry, true), ...(slot ? { gate: slot.id } : {}),
      // A request from before rules were kept has none.
      ...(slot?.rule ? { rule: ruleOf(entry, slot) } : {}), ...(countsVotes(slot) ? { against: slot.refusals?.length ?? 0 } : {}),
      ...checksOf(entry), ...(entry.answer?.evidence ? { evidence: entry.answer.evidence } : {}),
      opened_at: seconds(req.created_at), settled_at: seconds(req.settled_at), ...(policy >= 0 ? { requirement: { policy } } : {})
    };
  });
}
