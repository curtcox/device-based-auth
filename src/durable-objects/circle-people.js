/**
 * People and software agents in a circle (^mp-agent-members). Each side states what the member is:
 * the owner in the invitation or on the member, the member by accepting it. DBA checks neither.
 */

/**
 * Gates whose members are people the owner chose: a circle, which approves, and an identity gate
 * (identity-checks.js), which says who asks. They share members, invitations and announced changes.
 */
export const hasChosenMembers = gate => gate?.kind === 'circle' || gate?.kind === 'identity';

/** What may be stated about a member. */
export const isMemberKind = value => value === 'person' || value === 'agent';

/**
 * A member is an agent once either side says so, and a person only when both do. From before
 * anybody was asked it is `unstated`: it votes, and does not count as a person.
 * @returns {'person' | 'agent' | 'unstated'}
 */
export function kindOf({ stated = {} }) {
  if (stated.owner === 'agent' || stated.member === 'agent') return 'agent';
  return stated.owner === 'person' && stated.member === 'person' ? 'person' : 'unstated';
}

const isPerson = member => kindOf(member) === 'person';

/**
 * Could these members (and the owner, where their vote counts) together meet the settings? The
 * owner's never counts where the question is who the owner is (circle-owner-vote.js), so a circle
 * the sign-in settings name (`signsIn`) must do without it: otherwise it could let nobody in.
 */
export function canMeet({ n, min_people = 0, owner_votes }, members, signsIn = false) {
  const owner = owner_votes && !signsIn ? 1 : 0;
  return members.length + owner >= n && members.filter(isPerson).length + owner >= min_people;
}

/** Whether one who answered counts as a person now: the owner does, since that vote needs a passkey with user verification. */
const answeredByPerson = (gate, one) => one.owner === true || gate.members.some(m => one.identity === `dba:${m.account}` && isPerson(m));

/** Do these approvals meet the gate's rule? A group gate has no people to count. */
export const approvalsMeet = (gate, approvals) => approvals.length >= gate.n && (!gate.min_people || approvals.filter(a => answeredByPerson(gate, a)).length >= gate.min_people);

/** Can `approvals`, with those who may still approve (members, and the owner or not), still meet it? */
export function canStillMeet(gate, approvals, { members, owner }) {
  const people = approvals.filter(a => answeredByPerson(gate, a)).length + members.filter(isPerson).length + owner;
  return approvals.length + members.length + owner >= gate.n && people >= (gate.min_people ?? 0);
}
