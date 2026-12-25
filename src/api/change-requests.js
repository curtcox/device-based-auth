import { ApiError, assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { AUTHENTICATED, SESSION, canAccess, grantSpendCap } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { b64u } from '../../packages/verify/src/jose.js';
import { CHANGE_LIMITS } from '../utils/limits.js';
import { cleanGateInput } from '../durable-objects/gates.js';
import { updateAudience } from './audiences.js';
import { cleanKeyInput, makeKey } from './keys.js';
import { LIST_CHANGES } from './list-changes.js';
import { TRUST_CHANGES } from './trust-changes.js';
import { TOKEN_CHANGES } from './token-changes.js';
import { JOINED_CHANGES } from './joined-changes.js';
import { TAKEOVER_CHANGES } from './audience-takeover.js';
import { DELEGATE_CHANGES } from './audience-delegate.js';
import { exactly, namedBy } from './change-text.js';
import { DEVICE_KEY_ID } from '../../packages/verify/src/device-key.js';
import { checkSealingKey, sealTo } from '../../packages/verify/src/sealed.js';

const V1 = '/api/v1';
const access = AUTHENTICATED; const handler = 'change-requests';

/**
 * Asking the owner to approve one exact change (todo/owner_requests.md, ^owner-approved-changes),
 * for a device credential or API key that may make it but cannot show a recent sign-in.
 */
export const CHANGE_REQUEST_ROUTES = [
  { method: 'POST', path: `${V1}/change-requests`, access, handler, billable: 'change_request', summary: 'Ask the owner to approve one exact change: { kind, params, wait_seconds? (60 to 345600, default 900) }. Kinds: account_events_on { audience } (needs audiences:write), gate_add (a webhook or dba-device gate, as POST /api/v1/gates) gate_remove { gate } (both need gates:write), role_member_add { role, device } (needs roles:write), list_replace { list, name?, and the whole new areas, tz and windows, or cidrs } and list_delete { list } (both need networks:write, for that list if the grant names lists), trust_policy_add (as POST /api/v1/workload/trust-policies) and trust_policy_remove { policy } (both need workload:write), joined_enable { sites } (as POST /api/v1/joined; needs joined:write), joined_events_enable { topic, sources, budget_microdollars_per_month } (as POST /api/v1/joined/events; needs joined:write), audience_handover { audience } (let the account asking to take over your site have it at once; needs audiences:write), audience_delegate { audience, account } (ask that account to act for your site) and audience_delegate_accept { audience } (accept to act for another account\'s site; both need audiences:write), key_create { name, scopes, audiences?, seal_to } (as POST /api/v1/keys; needs keys:write) and enrollment_token_create { name, aud, grants, lifetime_seconds?, max_uses?, expires_in_days?, seal_to } (as POST /api/v1/enrollment-tokens; needs credentials:issue); for both, seal_to is the public P-256 JWK the new secret is sealed to. For a device credential or API key holding that scope. Nothing changes until the owner approves; the approval covers this change only, once.' },
  { method: 'GET', path: `${V1}/change-requests`, access, handler, summary: 'Changes asked for: all of the account\'s from a dashboard session, otherwise only those this credential asked for. Kept 30 days after they expire.' },
  { method: 'GET', path: `${V1}/change-requests/:id`, access, handler, summary: 'One change you asked for: status pending, approved, applying, applied (with result), denied, failed (with error) or expired. Poll it, or stop and come back.' },
  { method: 'POST', path: `${V1}/change-requests/:id/collect`, access, handler, noStore: true, summary: 'Collect the secret a key_create or enrollment_token_create change made (an API key\'s or an enrollment token\'s), once, with the device credential that asked: { sealed_secret }, a compact JWE (ECDH-ES, A256GCM) sealed to the seal_to key. It is deleted as it is answered.' },
  { method: 'POST', path: `${V1}/change-requests/:id/approve`, access: SESSION, handler, summary: 'Approve a change and carry it out: { digest } as you read it. Needs a dashboard session with a recent sign-in, on another device than the one that asked.' },
  { method: 'POST', path: `${V1}/change-requests/:id/deny`, access: SESSION, handler, summary: 'Refuse a change: { digest }. It can no longer be approved; the caller may ask again.' }
];

/** The kinds of gate that can be asked for. The others need secrets or a vendor's page to set up. */
export const REQUESTABLE_GATES = Object.freeze(['webhook', 'dba-device', 'webauthn']);

/** What stops working when a gate goes, in words the owner reads before approving. */
const usesText = ({ credentials }) => credentials.length ? `${namedBy(credentials)}: what could pass only through it will be refused` : 'no live credential names it';

/** The audience, if this account owns it and it has the webhook account changes go to. */
async function eventsAudience(env, account, name) {
  const current = await rpc(env.REGISTRY, 'global', 'get', { name });
  assert(current.owner === account, 'forbidden', 'You do not own this audience', 403);
  assert(current.revocation_webhook, 'no_webhook', 'Set revocation_webhook on the audience first', 409);
  return current;
}

async function findGate(env, account, id) {
  return (await rpc(env.ACCOUNTS, account, 'list-gates')).items.find(g => g.id === id && !g.builtin);
}

/**
 * The changes that can be asked for. `prepare` checks one against the account as it is and answers
 * { params, summary }: everything the owner approves, in full. `apply` carries it out, and is safe
 * to run again after an attempt that stopped part way.
 */
const CHANGE_KINDS = Object.freeze({
  ...LIST_CHANGES,
  ...TRUST_CHANGES,
  ...TOKEN_CHANGES,
  ...JOINED_CHANGES,
  ...TAKEOVER_CHANGES,
  ...DELEGATE_CHANGES,
  account_events_on: {
    scope: 'audiences:write', resource: params => params?.audience, spend: 'dba:audiences:write',
    async prepare(env, account, params) {
      exactly(params, ['audience']);
      const current = await eventsAudience(env, account, String(params.audience ?? ''));
      assert(!current.account_events, 'already_done', 'This audience already receives account changes', 409);
      // The address is part of what is approved: it decides who hears about the account.
      return { params: { audience: current.name, webhook: current.revocation_webhook }, summary: `Send your account's security changes to ${current.name}, at ${current.revocation_webhook}` };
    },
    async apply(env, account, params, { spend_cap }) {
      const current = await eventsAudience(env, account, params.audience);
      assert(current.revocation_webhook === params.webhook, 'change_outdated', 'The audience\'s webhook changed after this was approved; ask again', 409);
      if (!current.account_events) await updateAudience(current, { account_events: true }, env, { account, spend_cap });
      return { audience: params.audience, account_events: true };
    }
  },
  gate_add: {
    scope: 'gates:write',
    async prepare(env, account, params) {
      assert(REQUESTABLE_GATES.includes(params?.kind), 'invalid_change', `gate_add takes a gate of kind ${REQUESTABLE_GATES.join(', ')}; other kinds are set up in the dashboard`);
      const input = cleanGateInput(params, env);
      const what = {
        webhook: () => `the service at ${input.url} (${input.purpose === 'address' ? 'address checks' : 'approvals'})`,
        'dba-device': () => `the device ${input.device_id}`,
        webauthn: () => 'a passkey or security key you register as you approve'
      }[input.kind]();
      return { params: input, summary: `Add a gate that can approve requests for you: “${input.label}”, ${what}` };
    },
    apply: (env, account, params, { id }) => rpc(env.ACCOUNTS, account, 'create-gate', { input: params, account, change_id: id })
  },
  key_create: {
    scope: 'keys:write',
    async prepare(env, account, params, auth) {
      exactly(params, ['name', 'scopes', 'audiences', 'seal_to']);
      const { name, scopes, audiences } = await cleanKeyInput(env, account, params);
      let seal_to;
      try { seal_to = await checkSealingKey(params.seal_to); } catch (error) { assert(false, 'invalid_change', `seal_to must be the public P-256 key (JWK) the secret is sealed to: ${error.message}`); }
      // A caller may ask for more than it holds, but never without the owner seeing that.
      const wider = scopes.filter(scope => !(audiences ?? [undefined]).every(site => canAccess(auth, scope, site)));
      const reach = audiences ? `only for ${audiences.join(', ')}` : 'for your whole account';
      return { params: { name, scopes, ...(audiences ? { audiences } : {}), seal_to }, summary: `Create an API key “${name}” that can act ${reach} with ${scopes.join(', ')}${wider.length ? `. WIDER than the asker, which does not hold ${wider.join(', ')} itself` : ''}. Only the asker can read its secret` };
    },
    async apply(env, account, { name, scopes, audiences, seal_to }, { id }) {
      const { secret, ...key } = await makeKey(env, account, { name, scopes, audiences }, id.replace(/^chg_/, 'key_'));
      return { id: key.id, name: key.name, scopes: key.scopes, ...(audiences ? { audiences } : {}), sealed: await sealTo(seal_to, secret) };
    }
  },
  role_member_add: {
    scope: 'roles:write',
    async prepare(env, account, params) {
      exactly(params, ['role', 'device']);
      assert(DEVICE_KEY_ID.test(params.device), 'invalid_change', 'device must be a device key id (dk_…)');
      const role = await rpc(env.ACCOUNTS, account, 'get-named-list', { id: String(params.role ?? ''), kind: 'role' });
      assert(!role.members.includes(params.device), 'already_done', 'This device already holds the role', 409);
      assert(role.members.length < role.max_members, 'role_full', `This role holds ${role.members.length} of ${role.max_members}; remove one first`, 409);
      const known = (await rpc(env.ACCOUNTS, account, 'authorizations', { device: params.device })).items[0]?.devices[0]?.name;
      return { params: { role: role.id, device: params.device }, summary: `Let ${known ? `“${known}” (${params.device})` : `the device ${params.device}, which has no credential from you,`} act as “${role.name}”, which then holds ${role.members.length + 1} of ${role.max_members}` };
    },
    async apply(env, account, { role, device }) {
      await rpc(env.ACCOUNTS, account, 'role-member', { id: role, device });
      return { role, device, member: true };
    }
  },
  gate_remove: {
    scope: 'gates:write',
    async prepare(env, account, params) {
      exactly(params, ['gate']);
      const gate = await findGate(env, account, params.gate);
      assert(gate, 'not_found', 'Gate not found', 404);
      const uses = await rpc(env.ACCOUNTS, account, 'gate-uses', { id: gate.id });
      // Deleting it would be refused, so do not ask the owner to approve that.
      assert(!uses.sign_in_gates.length, 'gate_in_sign_in_gates', `Your sign-in gates name this gate (${uses.sign_in_gates.join(', ')}): the owner removes it from them first, in the dashboard`, 409, { lists: uses.sign_in_gates });
      return { params: { gate: gate.id }, summary: `Remove the gate “${gate.label}” (${gate.kind}); ${usesText(uses)}` };
    },
    async apply(env, account, params) {
      if (await findGate(env, account, params.gate)) await rpc(env.ACCOUNTS, account, 'delete-gate', { id: params.gate });
      return { gate: params.gate, deleted: true };
    }
  }
});

/**
 * A passkey is registered by the browser that approves it, so only the dashboard can, and only the
 * approver is given the registration challenge.
 */
const needsDashboard = change => change.kind === 'gate_add' && change.params.kind === 'webauthn';

/** What an approval is bound to: the account, who asks, and the change in full. */
async function changeDigest(account, requester, { kind, params, summary }) {
  const bytes = new TextEncoder().encode(JSON.stringify(['dba-change/1', account, requester.kind, requester.id, kind, params, summary]));
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

/** The caller as a requester, or null for a signed-in person (who makes changes directly). */
function requesterOf(auth) {
  if (auth.kind === 'key') return { kind: 'key', id: auth.key_id, name: auth.oauth ? 'A connected app' : 'An API key' };
  if (auth.device) return { kind: 'device', id: auth.device.payload.cid, name: auth.device.payload.device?.name ?? 'Unnamed device', device_id: auth.device.payload.sub };
  return null;
}

/**
 * Carry out a change its owner approved, if nobody has. Called by whatever learns of the approval
 * first: the answer itself, the dashboard, or the caller polling. Answers the change as it now is.
 */
async function settleApprovedChange(env, account, id) {
  const claim = await rpc(env.ACCOUNTS, account, 'claim-change-request', { id });
  if (!claim.claimed) return rpc(env.ACCOUNTS, account, 'get-change-request', { id });
  const { change, requester, spend_cap } = claim;
  let outcome; let setup;
  try {
    assert(change.digest === await changeDigest(account, requester, change), 'change_mismatch', 'The stored change is not the one that was approved', 409);
    const { setup: forApprover, sealed, ...result } = await CHANGE_KINDS[change.kind].apply(env, account, change.params, { id, spend_cap: spend_cap ?? undefined });
    outcome = { result, ...(sealed ? { sealed } : {}) }; setup = forApprover;
  } catch (error) {
    // A refusal ends the change. A fault does not: the next caller tries again once the lease ends.
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    outcome = { error: { code: error.code, message: error.message } };
  }
  const finished = await rpc(env.ACCOUNTS, account, 'finish-change-request', { id, ...outcome });
  // Never stored with the change: whoever asked can read that.
  return setup ? { ...finished, setup } : finished;
}

/** After a gate answer: if it approved a change, carry it out. The answer stands either way. */
export async function applyAnsweredChange(env, account, answered) {
  if (!answered.change || answered.status !== 'allowed') return answered;
  try { return { ...answered, change: { ...answered.change, status: (await settleApprovedChange(env, account, answered.change.id)).status } }; } catch { return answered; }
}

async function ask(request, env, auth) {
  const body = await readJson(request, 16384);
  const requester = requesterOf(auth);
  assert(requester, 'change_request_not_needed', 'You are signed in: make the change directly. Change requests are for device credentials and API keys', 409);
  assert(typeof body.kind === 'string' && Object.hasOwn(CHANGE_KINDS, body.kind), 'invalid_change', `kind must be one of ${Object.keys(CHANGE_KINDS).join(', ')}`);
  const kind = CHANGE_KINDS[body.kind];
  const resource = kind.resource?.(body.params);
  assert(canAccess(auth, kind.scope, typeof resource === 'string' ? resource : undefined), 'insufficient_scope', `Asking for ${body.kind} needs ${kind.scope}`, 403);
  const wait = body.wait_seconds ?? CHANGE_LIMITS.defaultWait;
  assert(Number.isSafeInteger(wait) && wait >= CHANGE_LIMITS.minWait && wait <= CHANGE_LIMITS.maxWait, 'invalid_change', `wait_seconds must be ${CHANGE_LIMITS.minWait} to ${CHANGE_LIMITS.maxWait}`);
  const change = { kind: body.kind, ...await kind.prepare(env, auth.account, body.params, auth) };
  assert(new TextEncoder().encode(JSON.stringify(change)).length <= CHANGE_LIMITS.bytes, 'change_too_large', `A change request holds at most ${CHANGE_LIMITS.bytes / 1024} KiB: the owner makes a longer change in the dashboard`, 413);
  const digest = await changeDigest(auth.account, requester, change);
  const spend_cap = kind.spend ? grantSpendCap(auth, kind.spend, resource) : undefined;
  const { charged, ...made } = await rpc(env.ACCOUNTS, auth.account, 'change-request', { change: { ...change, digest }, requester, wait_seconds: wait, price: price('change_request'), spend_cap, dashboard_only: needsDashboard(change), account: auth.account });
  return { ...made, cost_microdollars: charged };
}

export async function changeRequests(route, request, env, auth) {
  const { id } = route.params;
  if (request.method === 'GET') {
    const requester = canAccess(auth, SESSION) && auth.kind !== 'key' ? null : requesterOf(auth);
    if (!id) return rpc(env.ACCOUNTS, auth.account, 'list-change-requests', { requester });
    const found = await rpc(env.ACCOUNTS, auth.account, 'get-change-request', { id, requester });
    return ['approved', 'applying'].includes(found.status) && !needsDashboard(found) ? settleApprovedChange(env, auth.account, id) : found;
  }
  if (!id) return ask(request, env, auth);
  if (route.path.endsWith('/collect')) {
    const requester = requesterOf(auth);
    assert(requester, 'insufficient_scope', 'Only the credential that asked for a secret can collect it', 403);
    return rpc(env.ACCOUNTS, auth.account, 'collect-change-secret', { id, requester });
  }
  const approve = route.path.endsWith('/approve');
  if (approve) requireRecentSignIn(auth, 'approve a change');
  const { digest } = await readJson(request, 4096);
  const decided = await rpc(env.ACCOUNTS, auth.account, 'decide-change-request', { id, digest, approve, device_id: auth.device?.payload.sub ?? null });
  return approve ? settleApprovedChange(env, auth.account, id) : decided;
}
