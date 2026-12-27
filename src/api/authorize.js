import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { verifyCredential, verifyProof, VerificationError, CONNECTOR_TYP } from '../../packages/verify/src/credential.js';
import { evaluateGrants, actionNamespace, orgRequirements, grantCaveats } from '../../packages/verify/src/grants.js';
import { jwks, issuerName } from '../services/issuer.js';
import { decodeJws } from '../../packages/verify/src/jose.js';
import { MESSAGE_MAX_LENGTH, MESSAGE_REPLAY_TTL, verifyMessage } from '../../packages/verify/src/message.js';
import { acceptsGrantor } from '../../packages/verify/src/grantors.js';
import { resolveAddressLists } from '../services/address-lists.js';
import { resolveNamedLists } from '../services/named-lists.js';
import { resolveAddressWebhooks } from '../services/address-check.js';
import { resolveOnlineDns } from '../services/online-dns.js';
import { resolveOnlineRoute } from '../services/online-route.js';
import { validateServiceCircle } from '../durable-objects/service-circles.js';
import { PROOF_MEMORY_S } from '../utils/limits.js';
import { cleanExtraGates } from './audience-gate-policy.js';
import { circleGatesAvailable } from '../durable-objects/circle-gates.js';
import { MINUTE } from '../utils/time.js';
import { dashboardLink } from '../utils/dashboard-link.js';
import { mayActFor } from '../services/site-delegate.js';

// Per environment (a Worker has one; tests make many), so a cached record never crosses registries.
const audienceCaches = new WeakMap();
async function audience(env, name) {
  let audienceCache = audienceCaches.get(env);
  if (!audienceCache) { audienceCache = new Map(); audienceCaches.set(env, audienceCache); }
  const cached = audienceCache.get(name);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = await rpc(env.REGISTRY, 'global', 'get', { name });
  audienceCache.set(name, { value, expires: Date.now() + MINUTE });
  return value;
}

/**
 * The audience, if `account` may ask for its decisions. An account named to act for it is checked
 * against the record as it is now, not the one kept a minute, so ending that takes effect at once.
 */
async function audienceOf(env, name, account) {
  let registered = await audience(env, name);
  if (registered.owner !== account) registered = await rpc(env.REGISTRY, 'global', 'get', { name });
  assert(mayActFor(registered, account), 'forbidden', 'You can only ask for decisions for audiences you own, or that their owner let you act for', 403);
  return registered;
}

/**
 * The only location kept in the decision log: an ISO country code, from the network the caller
 * observed or else the one the device reported (master plan §10). Coordinates, regions and IPs
 * are evaluated and then forgotten.
 * @param {{ network?: object, device?: object }} location
 * @returns {string|null}
 */
function coarseCountry(location) {
  for (const source of [location.network, location.device]) {
    const country = source?.country;
    if (typeof country === 'string' && /^[A-Za-z]{2}$/.test(country)) return country.toUpperCase();
  }
  return null;
}

/** Who a message says it is for; verifyMessage then checks its signature and shape. */
function messageAddressee(jws) {
  try { return decodeJws(jws, MESSAGE_MAX_LENGTH).payload.to; } catch { return null; }
}

/**
 * The protected request a gate request is bound to (FK3): `request.body_sha256` with its method and
 * URL. Given, a gate request is opened (and an approval used) only for that exact request, and
 * webhook gates are told it, so a service can bind its own procedure to exactly that action.
 */
function requestDigest(request) {
  if (request?.body_sha256 === undefined) return null;
  assert(typeof request.body_sha256 === 'string' && /^[A-Za-z0-9_-]{43}$/.test(request.body_sha256), 'invalid_request', 'request.body_sha256 must be the SHA-256 of the body as base64url (43 characters; an empty body hashes as 47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU)');
  assert(typeof request.method === 'string' && request.method.length <= 16 && typeof request.url === 'string' && request.url.length <= 2048, 'invalid_request', 'request.body_sha256 needs request.method and request.url');
  return { method: request.method.toUpperCase(), url: request.url, body_sha256: request.body_sha256 };
}

/** Check the request's shape; returns the protected request it is bound to (`http`, or null) and the extra gates it asks for. */
function checkDecisionRequest(env, body, binding) {
  assert(typeof body.audience === 'string', 'invalid_request', 'audience is required');
  assert(typeof body.action === 'string' && body.action.length <= 300, 'invalid_request', 'action is required');
  assert(body.resource === undefined || (typeof body.resource === 'string' && body.resource.length <= 1024), 'invalid_request', 'resource must be a string');
  validateServiceCircle(body.service_circle, body.action, body.resource);
  const http = requestDigest(body.request); const extra_gates = cleanExtraGates(body.extra_gates);
  assert(!binding || !extra_gates, 'invalid_request', 'extra_gates is for POST /api/v1/authorize');
  assert((body.service_circle?.mode === 'bind') === binding, 'invalid_circle_binding', 'Use the binding endpoint for initial service consent');
  if (body.service_circle) assert(circleGatesAvailable(env), 'not_found', 'Service circles are turned off on this server', 404);
  return { http, extra_gates };
}

/** Why the audience does not take this (valid) credential, as [code, message], or null. */
function audienceRefusal(body, payload, registered) {
  if (body.service_circle && !payload.cnf?.jkt) return ['proof_required', 'Service circle decisions require a device-bound credential'];
  // An audience that turned access tokens off refuses the ones issued before it did.
  if (payload.svc !== 'connector' && !payload.cnf && registered.accept_access_tokens === false) return ['access_tokens_refused', `${body.audience} does not accept access tokens`];
  // Credentials from accounts the audience's owner does not accept (grantable_by), including
  // ones issued before the owner limited it.
  if (!acceptsGrantor(registered, payload.acct)) return ['grantor_not_accepted', `${body.audience} accepts credentials only from accounts its owner chose`];
  return null;
}

/**
 * A device message (spec/messages.md) in place of a proof. Whether it is addressed to the caller is
 * the caller's to check: only it knows the device and role names it answers to.
 */
async function messagePossession(body, payload, now) {
  assert(payload.cnf && typeof body.message === 'string' && body.proof === undefined, 'invalid_request', 'Send message or proof, not both, with a device credential');
  const message = (await verifyMessage(body.message, { credential: payload, names: [messageAddressee(body.message)], now })).payload;
  if (message.act !== body.action || message.res !== body.resource) return { refusal: ['message_mismatch', 'action and resource must be the ones in the message (act, res)'] };
  if (!/^(device|role):/.test(message.to) && message.to !== body.audience) return { refusal: ['wrong_addressee', `The message is for ${message.to}`] };
  return { proof_jti: `m:${payload.cnf.jkt}:${message.jti}`, proof_memory: MESSAGE_REPLAY_TTL };
}

/** How the caller's device showed it holds the credential's key: { proof_jti, proof_memory, loc? } or { refusal }. */
async function possession(body, payload, now) {
  if (body.message !== undefined) return messagePossession(body, payload, now);
  if (!payload.cnf?.jkt) return { proof_jti: null, proof_memory: PROOF_MEMORY_S };
  assert(typeof body.proof === 'string' && body.request?.method && body.request?.url, 'proof_required', 'A device credential needs proof, request.method and request.url');
  const proof = await verifyProof(body.proof, { method: body.request.method, url: body.request.url, credential: body.credential, jkt: payload.cnf.jkt, now });
  return { proof_jti: `${proof.jkt}:${proof.jti}`, proof_memory: PROOF_MEMORY_S, loc: proof.loc };
}

/** True when `jws` is a DBA connector token (typ "at+jwt", svc "connector"). */
function isConnectorJwt(jws) {
  try {
    const { header, payload } = decodeJws(jws);
    return header.typ === CONNECTOR_TYP && payload.svc === 'connector';
  } catch { return false; }
}

/** Verify the credential and what the device sent with it: { payload, held } or { refusal: [code, message] }. */
async function verifyCaller(env, body, registered, now) {
  try {
    const typ = isConnectorJwt(body.credential) ? 'connector' : 'any';
    const { payload } = await verifyCredential(body.credential, { jwks: jwks(env), issuer: issuerName(env), audience: body.audience, typ, now });
    const refusal = audienceRefusal(body, payload, registered);
    if (refusal) return { refusal };
    const held = await possession(body, payload, now);
    return held.refusal ? held : { payload, held };
  } catch (error) {
    if (error instanceof VerificationError || error.code === 'proof_required') return { refusal: [error.code, error.message] };
    throw error;
  }
}

/** Callers may cache an allow briefly unless counters or gates were involved. */
const cacheableFor = (decision, grant, circle) => !circle && decision.allow && !decision.gates && !grant?.limits?.uses && !grant?.require?.step_up && !grant?.require?.gates ? 30 : 0;

/** Why not, for a denied decision: the account's reasons, else the evaluator's. */
function denialReasons(decision, evaluation) {
  if (decision.allow) return [];
  return decision.reasons.length ? decision.reasons : evaluation.reasons.flat();
}

/**
 * Online authorization (metered, billed to the audience's owner). Adds what offline verification
 * cannot do: instant revocation, usage counters, step-up approval and a decision log.
 * Every decision is billed, including denials.
 */
export async function authorize(request, env, auth, binding = false) {
  const body = await readJson(request, 65536);
  const { http, extra_gates } = checkDecisionRequest(env, body, binding);
  const registered = await audienceOf(env, body.audience, auth.account);
  assert(actionNamespace(body.action) === registered.namespace, 'invalid_request', `Actions for ${body.audience} start with "${registered.namespace}:"`);
  const kind = binding ? 'trust_change' : 'decision';
  const charged = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind, amount: price(kind), aggregate: kind === 'decision', detail: { audience: body.audience } });
  const cost = { cost_microdollars: charged.charged, balance_microdollars: charged.balance_microdollars };
  const now = Math.floor(Date.now() / 1000);
  const { payload, held, refusal } = await verifyCaller(env, body, registered, now);
  if (refusal) return { allow: false, code: refusal[0], message: refusal[1], reasons: [], ...cost };
  const { decision, evaluation } = await decideGrants(env, {
    payload, registered, action: body.action, resource: body.resource, location: { network: body.context?.network, device: held.loc }, route: body.route, proof: body.proof, http, service_circle: body.service_circle, extra_gates, caller: auth.account, now,
    proof_jti: held.proof_jti, proof_memory: held.proof_memory
  });
  const grant = decision.allow ? payload.grants[decision.grant_index] : null;
  return {
    allow: decision.allow, ...(decision.circle_policy ? { circle_policy: decision.circle_policy, circle_binding: decision.circle_binding } : {}), code: decision.code, grant_index: decision.grant_index ?? null, reasons: denialReasons(decision, evaluation),
    per_grant_reasons: evaluation.reasons, caveats: grantCaveats(grant),
    step_up: decision.step_up ? { ...decision.step_up, approve_url: dashboardLink(env, '#approvals', payload.acct) } : undefined,
    extra_gates, missing: decision.missing, gate_request: decision.gate_request, gate_requests: decision.gate_requests, gate_requirement: decision.gate_requirement, gates: decision.gates, by_timeout: decision.by_timeout || undefined,
    device_id: payload.sub, account: payload.acct, cid: payload.cid,
    expires_in: cacheableFor(decision, grant, body.service_circle), ...cost
  };
}

/** What the evaluator needs of an audience's gate policy: only a refusal of fail_open. */
const evaluatorPolicy = policy => policy?.fail_open === false ? { gates: { fail_open: false } } : undefined;
/** What the account's gate engine needs of it: which gates are required, if any are. */
const enginePolicy = policy => policy?.require ? policy : null;

/**
 * What a verified credential's grants say to one action at a site, online: places, lists, names and
 * hops are looked up, and the credential's account checks what only it knows (revocation, uses,
 * gates, the proof's first use). `proof` is the DPoP JWS a relay chain is bound to; `proof_jti` is
 * null when the proof was already spent. `sign_in` ({ code, acr_values }) stores that sign-in code
 * with the decision that allows it.
 */
export async function decideGrants(env, { payload, registered, action, resource, location, route, proof, proof_jti = null, proof_memory = PROOF_MEMORY_S, http = null, service_circle, extra_gates, caller, sign_in, now }) {
  // The audience's gate policy: fail_open is applied by the evaluator (to entries, through the
  // candidates); whether the grant's gates are those it requires is checked in the account, which
  // knows its gates (spec/evaluation.md §3.8).
  const policy = registered.catalog?.find(c => c.action === action)?.gates ?? null;
  // A credential with confirm is checked against the account's record of its last confirmation
  // (in the account, below); the evaluator gets a stand-in so it checks everything else.
  const confirmation = payload.confirm ? { iat: now, exp: now + 120, by_timeout: false } : undefined;
  const address_lists = await resolveAddressLists(env, payload.grants);
  const namedLists = await resolveNamedLists(env, payload);
  // Relay hops the relying party received (B10 N5), checked like an offline verifier does.
  const routed = await resolveOnlineRoute(env, payload, { route, proof, peer: location.network?.ip, audience: registered.name, now });
  // Organisation requirements (VX7) read the account's membership cache: one call, only when needed.
  const requirements = payload.grants.flatMap(g => orgRequirements(g?.require));
  const memberships = requirements.length ? (await rpc(env.ACCOUNTS, payload.acct, 'memberships-for', { requirements })).memberships : undefined;
  const context = { now, action, resource, location, online: true, address_lists, ...namedLists, ...routed, memberships, attestation: payload.device?.attestation, confirmation, policy: evaluatorPolicy(policy) };
  let evaluation = evaluateGrants(payload.grants, context);
  // DNS names (net.client.addresses.dns) are resolved only for grants that fail on the address alone.
  const dns = await resolveOnlineDns(env, payload.grants, evaluation.results);
  if (Object.keys(dns).length) { context.dns = dns; evaluation = evaluateGrants(payload.grants, context); }
  // Address webhooks (B10 N6) are asked only when one could pass a grant that fails on the address
  // alone; each question costs the credential's account address_check, and any failure allows nothing.
  const address_webhook = await resolveAddressWebhooks(env, payload, { results: evaluation.results, action, audience: registered.name, addr: location.network?.ip });
  if (Object.keys(address_webhook).length) evaluation = evaluateGrants(payload.grants, { ...context, address_webhook });
  // Gates (step-up is the owner gate) are decided by the account's gate engine.
  const candidates = evaluation.results.map((r, index) => ({ index, ok: r.ok, uses: r.online.uses, step_up: r.online.step_up, gates: r.online.gates, gates_reuse_s: r.online.gates_reuse_s, fail_open: policy?.fail_open === false ? false : r.online.fail_open, confirmation: payload.grants[index]?.require?.confirmation === true })).filter(c => c.ok).map(({ ok: _ok, ...c }) => c);
  const decision = await rpc(env.ACCOUNTS, payload.acct, 'authorize', { service_circle, account: payload.acct, cid: payload.cid, jti: payload.jti, status_list: payload.status.status_list, proof_jti, proof_exp: now + proof_memory, proof_memory, candidates, action, resource, audience: registered.name, http, extra_gates, caller, country: coarseCountry(location), token_namespace: payload.cnf?.jkt ? null : registered.namespace, gate_policy: enginePolicy(policy), ...(sign_in ? { sign_in } : {}) });
  return { decision, evaluation };
}
