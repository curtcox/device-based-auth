import { assert, readJson, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { canAccess, SESSION } from '../auth/scopes.js';
import { requireRecentSignIn, recentlySignedIn } from '../auth/reverify.js';
import { GATE_ANSWER_MAX } from '../utils/limits.js';
import { cleanGateInput, signGateTest, postGateEvent } from '../durable-objects/gates.js';
import { checkEvidence } from '../durable-objects/gate-evidence.js';
import { decodeJws } from '../../packages/verify/src/jose.js';
import { price } from '../utils/pricing.js';
import { verifyToken } from '../auth/tokens.js';
import { applyAnsweredChange, REQUESTABLE_GATES } from './change-requests.js';
import { rosterName } from '../services/rosters.js';

/** One gate with what uses it, or all of them. */
async function readGates(id, env, auth) {
  if (!id) return withRosterCounts(env, await rpc(env.ACCOUNTS, auth.account, 'list-gates'));
  const gate = (await rpc(env.ACCOUNTS, auth.account, 'list-gates')).items.find(g => g.id === id && !g.builtin);
  assert(gate, 'not_found', 'Gate not found', 404);
  const { credentials, sign_in_gates } = await rpc(env.ACCOUNTS, auth.account, 'gate-uses', { id: gate.id });
  return { ...gate, used_by: { credentials, sign_in_gates } };
}

/**
 * The account's gates (task B7): GET lists them (with the built-in owner gate), POST adds one,
 * DELETE removes one. Changing gates needs a recent sign-in (plan §8): a stolen session must not
 * be able to swap a phone's gate for its own device. The one exception is a dashboard device of an
 * account with no other way to confirm its owner: POST { kind: 'webauthn', delayed: true } registers
 * a first passkey that counts only after 72 hours (account/first-passkey.js), and DELETE of a
 * passkey still waiting cancels it without a recent sign-in.
 */
export async function gates(route, request, env, auth) {
  if (request.method === 'GET') return readGates(route.params.id, env, auth);
  if (new URL(request.url).pathname.endsWith('/test')) return testGate(route, env, auth);
  const person = auth.kind === 'device' && canAccess(auth, SESSION);
  if (person && route.params.id && !recentlySignedIn(auth)) return finishOrCancelFirstPasskey(route, request, env, auth);
  const adding = request.method === 'POST' && !route.params.id ? await readJson(request, 8192) : null;
  if (person && adding?.delayed === true) return addFirstPasskey(adding, env, auth);
  requireRecentSignIn(auth, 'change your gates', request.method === 'DELETE' ? 'gate_remove' : REQUESTABLE_GATES.includes(adding?.kind) ? 'gate_add' : null);
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'delete-gate', { id: route.params.id });
  if (route.params.id) return rpc(env.ACCOUNTS, auth.account, 'activate-gate', { id: route.params.id, body: await readJson(request, 16384), account: auth.account });
  const input = cleanGateInput(adding, env);
  if (input.kind === 'circle' || input.kind === 'identity') assert(canAccess(auth, SESSION), 'session_required', 'Circle setup belongs to the signed-in person', 403);
  if (input.kind === 'group') await checkRoster(env, input);
  return rpc(env.ACCOUNTS, auth.account, 'create-gate', { input, account: auth.account });
}

/** A dashboard device asks for a first passkey that waits (account/first-passkey.js checks it may). */
async function addFirstPasskey(body, env, auth) {
  assert(body.kind === 'webauthn', 'invalid_gate', 'Only a passkey or security key (kind "webauthn") can be added with delayed: true');
  // It will be the account's only proof of its owner, so holding the key must not be enough.
  const input = cleanGateInput({ ...body, user_verification: 'required' }, env);
  const { cid, sub: device_id } = auth.device.payload;
  return rpc(env.ACCOUNTS, auth.account, 'create-gate', { input, account: auth.account, delayed: { cid, device_id } });
}

/** Without a recent sign-in, a dashboard device may only finish the passkey it asked for, or cancel one that waits. */
async function finishOrCancelFirstPasskey(route, request, env, auth) {
  const { id } = route.params;
  try {
    if (request.method === 'DELETE') return await rpc(env.ACCOUNTS, auth.account, 'delete-gate', { id, stale: true });
    return await rpc(env.ACCOUNTS, auth.account, 'activate-gate', { id, body: await readJson(request, 16384), account: auth.account, stale_cid: auth.device.payload.cid });
  } catch (error) {
    if (error?.code === 'needs_recent_sign_in') requireRecentSignIn(auth, 'change your gates');
    throw error;
  }
}

/**
 * A group gate needs the organisation's roster (todo/group_gate.md decision 5): DBA knows an
 * organisation's people only once its admin let DBA read them, and a group no one is known to
 * be in could never approve anything.
 */
async function checkRoster(env, input) {
  const counts = await rpc(env.ROSTERS, rosterName(input.provider, input.org), 'roster-counts', { group: input.group ?? '' });
  assert(counts.identities > 0, 'roster_unavailable', ROSTER_CONSENT[input.provider], 409);
  assert(counts.members > 0, 'unknown_group', 'DBA knows no members of that group; check its id', 409);
}

const ROSTER_CONSENT = {
  github: 'DBA cannot see that organisation\'s members yet: an organisation owner has to install the devicebasedauth.org GitHub App with members read access',
  entra: 'DBA cannot see that tenant\'s groups yet: a tenant administrator has to grant devicebasedauth.org admin consent to read groups',
  google: 'DBA cannot see that Workspace\'s groups yet: a Workspace administrator has to give devicebasedauth.org read access to groups'
};

/** Group gates show how many members their roster knows (counts only: no route lists names). */
async function withRosterCounts(env, list) {
  const items = [];
  for (const gate of list.items) {
    if (gate.kind !== 'group') { items.push(gate); continue; }
    const counts = await rpc(env.ROSTERS, rosterName(gate.provider, gate.org), 'roster-counts', { group: gate.group ?? '' });
    items.push({ ...gate, members: counts.members });
  }
  return { ...list, items };
}

/**
 * POST /api/v1/gates/:id/test: send a webhook gate a signed gate.test message now and report what
 * its service answered (read price). No recent sign-in: it changes nothing. Other kinds would
 * reach a person (a push, a notice), so only webhook gates can be tested.
 */
async function testGate(route, env, auth) {
  const gate = (await rpc(env.ACCOUNTS, auth.account, 'list-gates')).items.find(g => g.id === route.params.id);
  assert(gate, 'not_found', 'Gate not found', 404);
  assert(gate.kind === 'webhook', 'not_testable', 'Only approval-service (webhook) gates can be tested; test the others by using a grant that names them', 409);
  await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'read', amount: price('read'), aggregate: true, detail: { gate: gate.id } });
  const jws = await signGateTest(env, { gate, account: auth.account });
  const result = await postGateEvent(env, gate.url, jws);
  // Evidence that a real answer would be refused for (an answer at once gets no reply saying so).
  const evidence_error = await checkEvidence(result.evidence, { publicJwk: gate.public_jwk, request: decodeJws(jws).payload.jti, now: Date.now() }).then(() => undefined, error => error.message);
  return { gate: gate.id, url: gate.url, delivered: result.delivered, status: result.status, decision: result.decision ?? null, ...(result.error ? { error: result.error } : {}), ...(evidence_error ? { evidence_error } : {}), cost_microdollars: price('read') };
}

/** A TOTP code, security-key assertion, or digital-credential presentation offered as proof with an answer. */
function cleanProof(body) {
  const proof = {};
  if (body.number !== undefined) { assert(/^\d{2}$/.test(String(body.number)), 'invalid_answer', 'number must be the two-digit number shown where the sign-in waits'); proof.number = String(body.number); }
  if (body.totp !== undefined) { assert(typeof body.totp?.code === 'string' && body.totp.code.length <= 12, 'invalid_answer', 'totp.code must be the 6-digit code'); proof.totp = { code: body.totp.code }; }
  if (body.webauthn !== undefined) {
    const w = body.webauthn;
    assert(w && ['credential_id', 'clientDataJSON', 'authenticatorData', 'signature'].every(k => typeof w[k] === 'string' && w[k].length <= 8192), 'invalid_answer', 'webauthn must carry credential_id, clientDataJSON, authenticatorData and signature (base64url)');
    proof.webauthn = { credential_id: w.credential_id, clientDataJSON: w.clientDataJSON, authenticatorData: w.authenticatorData, signature: w.signature };
  }
  if (body.digital_credential !== undefined) {
    const dc = body.digital_credential;
    const tok = dc?.vp_token;
    const ok = typeof tok === 'string' ? tok.length > 0 && tok.length <= 90000
      : (tok && typeof tok === 'object' && typeof tok.cred_0 === 'string' && tok.cred_0.length > 0 && tok.cred_0.length <= 90000);
    assert(ok, 'invalid_answer', 'digital_credential.vp_token must be a base64url mdoc presentation (or { cred_0 })');
    proof.digital_credential = { vp_token: typeof tok === 'string' ? tok : { cred_0: tok.cred_0 } };
  }
  return proof;
}

function cleanAnswer(body) {
  assert(body.entry === undefined || (Number.isSafeInteger(body.entry) && body.entry >= 0 && body.entry < 3), 'invalid_answer', 'entry must be 0, 1 or 2');
  assert(typeof body.gate === 'string' && body.gate.length <= 80, 'invalid_answer', 'gate is required ("owner" or a gate id)');
  assert(body.decision === 'allow' || body.decision === 'deny', 'invalid_answer', 'decision must be "allow" or "deny"');
  return { entry: body.entry, gate: body.gate, decision: body.decision, proof: cleanProof(body) };
}

/**
 * The approval page (/gate.html#<link>): a signed link names the account and one request. It
 * shows the request and takes answers proven with a factor (a TOTP code, a security key), so the
 * holder of an authenticator app or key answers without a devicebasedauth.org session (plan §4.3).
 */
export async function gateLinks(route, request, env) {
  const link = await verifyToken(route.params.token, 'dbag_', env.TOKEN_SIGNING_KEY, 2048);
  assert(link && typeof link.a === 'string' && typeof link.r === 'string', 'invalid_link', 'This approval link is invalid or has expired', 404);
  if (request.method === 'GET') return rpc(env.ACCOUNTS, link.a, 'link-gate-request', { id: link.r });
  // A webhook gate's late answer, signed with the key it registered (spec/events.md §6).
  if (new URL(request.url).pathname.endsWith('/callback')) return rpc(env.ACCOUNTS, link.a, 'webhook-gate-answer', { id: link.r, jws: await readText(request, GATE_ANSWER_MAX), account: link.a });
  const answer = cleanAnswer(await readJson(request, 98304));
  return applyAnsweredChange(env, link.a, await rpc(env.ACCOUNTS, link.a, 'answer-gate-request', { id: link.r, ...answer, answerer: { kind: 'link', device_id: null }, account: link.a }));
}

/**
 * Who is asking about gate requests: the account owner (a signed-in browser, or a dashboard device
 * with dba:session), or a device answering as a dba-device gate (dba:approvals:answer). API keys
 * neither see nor answer them: a gate is a person or a device, never a script holding a key.
 */
function answerer(auth) {
  if (auth.kind !== 'key' && canAccess(auth, SESSION)) return { kind: 'owner', device_id: auth.device?.payload.sub ?? null };
  if (auth.device && canAccess(auth, 'approvals:answer')) return { kind: 'device', device_id: auth.device.payload.sub };
  assert(false, 'insufficient_scope', 'Gate requests are seen and answered by the account owner or by a device holding dba:approvals:answer', 403);
}

/**
 * The device that asked, reading or withdrawing its own request with the credential that asked
 * (frame 1.4 durable gate requests, spec/frame.md §5.5). It needs no dba:* action: it sees only
 * requests that credential made.
 */
function requester(auth) {
  return auth.device && !auth.device.dba ? { device_id: auth.device.payload.sub, cid: auth.device.payload.cid } : null;
}

/** GET /gate-requests, GET /gate-requests/:id, POST /gate-requests/:id/answer, POST /gate-requests/:id/cancel. */
export async function gateRequests(route, request, env, auth) {
  const own = requester(auth);
  if (route.params.id && (route.path.endsWith('/cancel') || (request.method === 'GET' && own && !canAccess(auth, 'approvals:answer')))) {
    assert(own, 'insufficient_scope', 'A gate request is withdrawn by the device credential that asked for it', 403);
    if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'get-own-gate-request', { id: route.params.id, ...own });
    return rpc(env.ACCOUNTS, auth.account, 'cancel-gate-request', { id: route.params.id, ...own });
  }
  const who = answerer(auth);
  const device_id = who.kind === 'device' ? who.device_id : undefined;
  if (request.method === 'GET' && !route.params.id) return rpc(env.ACCOUNTS, auth.account, 'list-gate-requests', { device_id, account: auth.account });
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'get-gate-request', { id: route.params.id, device_id });
  const answer = cleanAnswer(await readJson(request, 98304));
  return applyAnsweredChange(env, auth.account, await rpc(env.ACCOUNTS, auth.account, 'answer-gate-request', { id: route.params.id, ...answer, answerer: who, account: auth.account }));
}
