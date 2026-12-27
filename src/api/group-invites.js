import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { canAccess, SESSION } from '../auth/scopes.js';
import { rosterName } from '../services/rosters.js';
import { readIdentityAnswer } from '../durable-objects/identity-checks.js';

/**
 * Group gate invites on the invited account (task B17 VX7, todo/group_gate.md §4.2): GET lists
 * the waiting invites with the setting and the muted askers; POST …/settings { enabled } turns
 * invites on or off; POST …/:id/mute mutes the account that sent an invite; DELETE
 * …/mutes/:id unmutes; POST …/:id/answer { decision, number? } answers (G4). Listing and answering
 * are for the owner or a device holding dba:approvals:answer (CLI `dba approvals`, MCP); settings and
 * mutes for the signed-in owner. API keys never: an approver is a person, or in a circle an agent
 * both sides called one (circle-people.js), and answers with a device's own key.
 */
export async function groupInvites(route, request, env, auth) {
  const path = new URL(request.url).pathname;
  assert(auth.kind !== 'key' && (canAccess(auth, SESSION) || (auth.device && canAccess(auth, 'approvals:answer'))), 'insufficient_scope', 'Group invites are seen and answered by the account owner or by a device holding dba:approvals:answer', 403);
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'list-group-invites');
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'unmute-group-invites', { id: route.params.id });
  if (path.endsWith('/answer')) return answerInvite(route, request, env, auth);
  if (path.endsWith('/mute')) return rpc(env.ACCOUNTS, auth.account, 'mute-group-invites', { id: route.params.id });
  const body = await readJson(request, 1024);
  assert(typeof body?.enabled === 'boolean', 'invalid_request', 'enabled must be true or false');
  return rpc(env.ACCOUNTS, auth.account, 'set-group-invites', { enabled: body.enabled });
}

/** The invited vendor identity must still be this account's, and still in the group. */
async function requireStillMember(env, account, invite, identity) {
  const owner = (await rpc(env.REGISTRY, 'global', 'identity-account', { key: identity.key })).account;
  assert(owner === account, 'identity_not_linked', 'The identity this invite was for is no longer linked to your account', 403);
  const member = await rpc(env.ROSTERS, rosterName(invite.provider, invite.org), 'roster-member', { group: invite.group ?? '', identity: identity.key });
  assert(member.member, 'not_a_member', 'You are no longer a member of that group', 403);
}

/**
 * Relay a member's answer to the asking account (todo/group_gate.md §4.3), after checking, now,
 * that the identity the invite named is still linked to this account (registry) and still a live
 * member of the group (roster): someone who left the team since being asked cannot answer.
 */
async function answerInvite(route, request, env, auth) {
  const body = await readJson(request, 8192);
  assert(body?.decision === 'allow' || body?.decision === 'deny', 'invalid_answer', 'decision must be "allow" or "deny"');
  assert(body.number === undefined || /^\d{2}$/.test(String(body.number)), 'invalid_answer', 'number must be the two-digit number shown where the sign-in waits');
  const { invite, identity } = await rpc(env.ACCOUNTS, auth.account, 'group-invite-for-answer', { id: route.params.id });
  const told = invite.identity_check ? await readIdentityAnswer(body, invite, auth) : {};
  if (identity.provider === 'dba') await rpc(env.ACCOUNTS, invite.from_account, 'circle-answerer', { id: invite.gate, member: auth.account, decision: body.decision });
  else await requireStillMember(env, auth.account, invite, identity);
  const who = identity.provider === 'dba' ? { provider: 'dba', subject: auth.account, display: {} } : { provider: identity.provider, subject: identity.subject, display: identity.display };
  const answerer = { kind: 'member', account: auth.account, identity: identity.key, ...who };
  const result = await rpc(env.ACCOUNTS, invite.from_account, 'group-answer', { request: invite.request, entry: invite.entry, gate: invite.gate, decision: body.decision, proof: { ...told, ...(body.number !== undefined ? { number: String(body.number) } : {}) }, answerer, account: invite.from_account });
  await rpc(env.ACCOUNTS, auth.account, 'group-invite-answered', { id: route.params.id, decision: body.decision });
  return { id: route.params.id, decision: body.decision, status: result.status };
}
