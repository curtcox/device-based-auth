/** Requests from other accounts that ask this one, through a group gate, a circle or an identity gate, as `dba approvals` shows and answers them. */
import { createIdentityReceipt, IDENTITY_CHECK_METHODS } from '@devicebasedauth/verify';
import { ApiError, UsageError } from '../errors.js';
import { cleanText } from '../text.js';

const SIGN_IN_LIKE = ['sign_in', 'dashboard', 'settings', 'reverify', 'recover'];
const REASONS = ['not_them', 'wrong'];

/** The question of an identity gate (spec/identity-checks.md): who it is, never whether it may go ahead. */
function describeQuestion({ id, identity_check: { question: q } }) {
  return [
    `${id}  Is it really ${cleanText(q.person)}? Someone using that account wants to ${cleanText(q.action)}${q.resource ? ` on ${cleanText(q.resource)}` : ''} at ${cleanText(q.audience)}${q.device_name ? `, from ${cleanText(q.device_name)}` : ''}`,
    '  Meet them, or call them yourself on a number you already have, and ask for the four words.',
    `  They must say: ${q.words.map(cleanText).join(' ')}`,
    `  Answer: dba approvals confirm ${id} --method in_person|call_back   (or deny ${id} --reason not_them|wrong)`
  ];
}

/** An invite as `dba approvals` prints it (every field is another account's text: shown plainly). */
export function describeInvite(i) {
  if (i.identity_check) return describeQuestion(i);
  const who = `${i.asker?.provider} ${i.asker?.display?.login ?? i.asker?.display?.upn ?? i.asker?.display?.email ?? i.asker?.subject}`;
  // An older server says neither how many were asked nor what a refusal does: there, one is enough.
  const rule = `${i.n}${i.of ? ` of ${i.of}` : ''} must approve${i.owner_votes ? ', and the one who asks can be one of them' : ''}${i.min_people ? `, at least ${i.min_people} of them people` : ''}; ${i.on_deny === 'vote' ? 'a refusal is one vote against' : 'one refusal stops it'}`;
  return [
    `${i.id}  ${who} asks "${i.label}" (${rule}) to allow ${i.action}${i.resource ? ` on ${i.resource}` : ''} at ${i.audience}`,
    `  Answer: dba approvals allow ${i.id}${SIGN_IN_LIKE.includes(i.purpose) ? ' --number NN' : ''}   (or deny)`
  ];
}

const send = async (profile, device, id, body) => profile.client.request('POST', `/api/v1/group-invites/${encodeURIComponent(id)}/answer`, { device, body });

/** Answer an invite with "allow" or "deny", as a member of the asker's group or circle. */
export async function answerInvite(profile, device, { id, decision, options }) {
  if (options.reason !== undefined && !(decision === 'deny' && REASONS.includes(options.reason))) throw new UsageError(`--reason goes with deny, and is ${REASONS.join(' or ')}`);
  let result;
  try { result = await send(profile, device, id, { decision, ...(options.number !== undefined ? { number: String(options.number) } : {}), ...(options.reason ? { reason: options.reason } : {}) }); }
  catch (error) {
    if (error.code === 'receipt_required') throw new UsageError(`${id} asks who it is, not whether it may go ahead. Check that it is them, then: dba approvals confirm ${id} --method in_person|call_back`);
    throw error;
  }
  return { result, outcome: `: the request is now ${result.status}` };
}

/** `dba approvals confirm`: say, signed by this device, that its user checked who asks. */
export async function confirmPerson(profile, device, { id, options }) {
  if (!id?.startsWith('ginv_') || !IDENTITY_CHECK_METHODS.includes(options.method)) throw new UsageError(`Usage: dba approvals confirm REQUEST --method ${IDENTITY_CHECK_METHODS.join('|')}  (how you made sure that it is them: you met, or you called a number you already had)`);
  const { items } = await profile.client.request('GET', '/api/v1/group-invites', { device });
  const question = items.find(i => i.id === id)?.identity_check?.question;
  if (!question) throw new ApiError(`${id} is not a request to confirm who someone is that waits for this account.`, 'not_found');
  const receipt = await createIdentityReceipt({ privateKey: device.key.privateKey, publicJwk: device.key.publicJwk, credential: device.credential, question, method: options.method });
  const result = await send(profile, device, id, { decision: 'allow', receipt });
  return { result, said: `Confirmed that it is ${cleanText(question.person)} who asks to ${cleanText(question.action)} at ${cleanText(question.audience)}. The request is now ${result.status}.` };
}
