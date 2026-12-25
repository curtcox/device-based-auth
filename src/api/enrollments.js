import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { isLedgerOnly } from '../services/first-party.js';
import { signToken, verifyToken } from '../auth/tokens.js';
import { decodeJws, verifyJws, jwkThumbprint } from '../../packages/verify/src/jose.js';
import { describeGrant, validateGrants } from '../../packages/verify/src/grants.js';
import { cleanDevice, cleanJwk, issueCredential, withAttestation, LIFETIME } from '../services/credentials.js';
import { verifyAttestation, createChallenge, checkChallenge, tpmEkAnchorsFor } from '../services/attestation.js';
import { startTpmActivation, tpmActivationResponse, ACTIVATION_PREFIX } from '../services/tpm-activation.js';
import { requireRecentSignIn, recentlySignedIn, hasDbaAction, readsOnlyForADay, READ_ONLY_SECONDS, reinstatingIssue } from '../auth/reverify.js';
import { parseAppOrigin, isSharedOrigin } from '../../packages/browser-sdk/frame/origins.js';
import { resolveAppManifest, readAppManifest, approveManifest, DEFAULT_APP_BUDGET_INTERVAL_SECONDS } from '../services/app-manifest.js';
import { JOINED_SITES, requireServiceOptIn } from '../services/joined.js';
import { enrollmentObservers, requestedAccount } from '../services/enrollment-observers.js';
import { approvalTimeout } from '../services/approval-timeout.js';
import { verifyCredential, VerificationError } from '../../packages/verify/src/credential.js';
import { credentialDeviceKeyId } from '../../packages/verify/src/device-key.js';
import { confirmProposalProblem } from '../../packages/verify/src/confirm-proposal.js';
import { jwks, issuerName } from '../services/issuer.js';
import { applyInvitation } from '../services/invitations.js';
import { acceptedAccounts } from '../services/grantors.js';
import { DAY_SECONDS, HOUR_SECONDS } from '../utils/time.js';

const ENROLL_TYP = 'dba-enroll+jwt';
const ENROLLMENT_SECONDS = 900;
const POLL_INTERVAL = 3;

/** Check the request's own signature and time: { jwk, payload }, with nothing in the payload checked but iat. */
async function openEnrollRequest(jws) {
  let decoded;
  try { decoded = decodeJws(jws); } catch { assert(false, 'invalid_request', 'request must be a compact JWS signed by the device key'); }
  const { header, payload } = decoded;
  assert(header.typ === ENROLL_TYP && header.alg === 'ES256', 'invalid_request', `request must have typ ${ENROLL_TYP} and alg ES256`);
  const jwk = cleanJwk(header.jwk);
  assert(await verifyJws(jws, jwk), 'invalid_request', 'request signature does not verify with its jwk');
  const now = Math.floor(Date.now() / 1000);
  assert(Number.isSafeInteger(payload.iat) && Math.abs(payload.iat - now) <= 600, 'invalid_request', 'request iat must be within 10 minutes');
  return { jwk, payload };
}

/** What an app manifest asks for: its audiences and grants, which the request may repeat but not change. */
async function manifestTerms(payload, env) {
  const requestedBy = parseAppOrigin(payload.requested_by)?.origin;
  assert(requestedBy, 'invalid_manifest', 'Manifest enrollment requires requested_by');
  const { manifest, aud, grants } = await resolveAppManifest(payload.manifest, requestedBy, env);
  const agrees = (asked, given) => asked === undefined || JSON.stringify(asked) === JSON.stringify(given);
  assert(agrees(payload.aud, aud) && agrees(payload.grants, grants), 'invalid_manifest', 'Manifest audiences and grants cannot be overridden');
  return { manifest, aud, grants };
}

/** An optional web origin the request names (return_origin, requested_by), or null. */
function requestOrigin(payload, name) {
  if (payload[name] === undefined) return null;
  const parsed = parseAppOrigin(payload[name]);
  assert(parsed, `invalid_${name}`, `${name} must be an https origin (or http on localhost)`);
  return parsed.origin;
}

/** The credential from before a key rotation, or from the account to link home to (spec/home-links.md); null without one. */
async function requestLineage(payload, jwk, env) {
  assert(payload.link_home === undefined || typeof payload.link_home === 'boolean', 'invalid_request', 'link_home must be true or false');
  assert(!payload.link_home || payload.prior_credential !== undefined, 'invalid_request', 'link_home needs prior_credential: the credential from the account to link to (spec/home-links.md)');
  return payload.prior_credential === undefined ? null : readPriorCredential(env, payload.prior_credential, jwk, payload.link_home === true);
}

/**
 * Check a device's enrollment request: a JWS (typ dba-enroll+jwt) signed by the new key, whose
 * public JWK is in the header. Returns { jwk, payload, lifetime, returnOrigin, requestedBy,
 * lifetimeRequested }. return_origin and requested_by (the web page that asked through the
 * embeddable frame, spec/frame.md §8) are each an https origin, or http on a loopback host.
 */
export async function readEnrollRequest(jws, { defaults, env, allowManifest = false, allowAccount = allowManifest } = {}) {
  const { jwk, payload: asked } = await openEnrollRequest(jws);
  // With an enrollment token the template supplies aud and grants the request leaves out.
  let payload = { ...asked, aud: asked.aud ?? defaults?.aud, grants: asked.grants ?? defaults?.grants };
  // An invitation (spec/home-links.md) pins the inviting account and what it offers.
  if (asked.invitation !== undefined) {
    assert(allowManifest && payload.manifest === undefined, 'invalid_invitation', 'An invitation is for interactive enrollment (POST /api/v1/enrollments), without an app manifest');
    payload = await applyInvitation(env, asked);
  }
  if (payload.manifest !== undefined) {
    assert(allowManifest, 'invalid_manifest', 'App manifests require interactive enrollment approval');
    Object.assign(payload, await manifestTerms(payload, env));
  }
  assert(Array.isArray(payload.aud) && payload.aud.length >= 1 && payload.aud.length <= 8 && payload.aud.every(a => typeof a === 'string' && a.length <= 253), 'invalid_audience', 'aud must list 1–8 audiences');
  const problems = validateGrants(payload.grants);
  assert(!problems.length, 'invalid_grants', problems.join('; '));
  const lifetime = payload.lifetime_seconds ?? LIFETIME.default;
  assert(Number.isSafeInteger(lifetime) && lifetime >= LIFETIME.min && lifetime <= LIFETIME.max, 'invalid_lifetime', 'lifetime_seconds out of range');
  const returnOrigin = requestOrigin(payload, 'return_origin');
  const requestedBy = requestOrigin(payload, 'requested_by');
  assert(allowManifest || payload.revocation_observers === undefined, 'invalid_request', 'Revocation observers require interactive enrollment');
  assert(allowAccount || payload.requested_account === undefined, 'invalid_request', 'Naming the account that must approve (requested_account) requires interactive enrollment');
  checkConfirmProposal(payload.confirm, allowManifest);
  const observers = enrollmentObservers(payload.revocation_observers, requestedBy, payload.aud);
  const account = requestedAccount(payload.requested_account);
  // Key attestation (optional): verified here so the result can travel in the signed ticket.
  const attestation = payload.attestation === undefined ? null : await verifyAttestation(payload.attestation, jwk, env);
  const lineage = await requestLineage(payload, jwk, env);
  return { jwk, payload, lifetime, returnOrigin, requestedBy, observers, account, attestation, lineage, lifetimeRequested: payload.lifetime_seconds !== undefined };
}

/** The periodic confirmation a request proposes (spec/credential.md §9), which only an approval page can show. */
function checkConfirmProposal(confirm, interactive) {
  if (confirm === undefined) return;
  assert(interactive, 'invalid_request', 'Proposing periodic confirmation requires interactive enrollment: nobody would see it');
  const problem = confirmProposalProblem(confirm);
  assert(!problem, 'invalid_confirm', problem);
}

/** { [name]: value }, or nothing when there is no value: tickets and answers leave out what is absent. */
const optional = (name, value) => (value ? { [name]: value } : {});

/**
 * prior_credential (spec/credential.md §3, `dk`): a current credential, from any account, for the
 * key that signed this request, so the new credential keeps that device's key id after a rotation.
 * Only the signature and key are checked here, without storage, since anyone may start an
 * enrollment; that it is unrevoked and still this key's is checked when the credential is issued.
 * Alone it says nothing about who owns the device, and nothing of it but the id reaches the
 * approver; with `link` (the request's link_home) its account becomes the new credential's
 * `home`, shown with the device's name there (spec/home-links.md).
 */
async function readPriorCredential(env, jws, jwk, link) {
  assert(typeof jws === 'string' && jws.length <= 16384, 'invalid_prior_credential', 'prior_credential must be a device credential');
  let prior;
  try { prior = await verifyCredential(jws, { jwks: jwks(env), issuer: issuerName(env), typ: 'device' }); }
  catch (error) { if (error instanceof VerificationError) assert(false, 'invalid_prior_credential', `prior_credential does not verify (${error.code})`); throw error; }
  assert(prior.payload.cnf.jkt === await jwkThumbprint(jwk), 'invalid_prior_credential', 'prior_credential must be for the key that signed this request');
  return { dk: credentialDeviceKeyId(prior.payload), acct: prior.payload.acct, cid: prior.payload.cid, ...(link ? { home: true, name: prior.payload.device?.name ?? null } : {}) };
}

/**
 * Start an enrollment. The device sends a JWS (typ dba-enroll+jwt) signed with its new key, the
 * public key in the header, asking for audiences and grants. Nothing is stored: the request
 * travels in a signed token inside the approval URL, so anonymous starts cost no storage.
 */
export async function startEnrollment(request, env) {
  const body = await readJson(request, 32768);
  const approvalSeconds = approvalTimeout(body.approval_timeout_seconds, ENROLLMENT_SECONDS);
  const { jwk, payload, lifetime, returnOrigin, requestedBy, observers, account, attestation, lineage } = await readEnrollRequest(body.request, { env, allowManifest: true });
  const now = Math.floor(Date.now() / 1000);
  const id = randomId('enr');
  const exp = now + approvalSeconds;
  const receiptSeconds = body.approval_timeout_seconds === undefined ? HOUR_SECONDS : approvalSeconds;
  const ticket = await signToken('enr_', { id, jwk, jkt: await jwkThumbprint(jwk), aud: payload.aud, grants: payload.grants, ...(observers.length ? { revocation_observers: observers } : {}), ...optional('requested_account', account), ...optional('invited', !!payload.invitation), ...optional('manifest', payload.manifest), ...optional('confirm', payload.confirm), device: cleanDevice(payload.device), attestation, ...optional('lineage', lineage), lifetime, return_origin: returnOrigin, ...optional('requested_by', requestedBy), ...(body.approval_timeout_seconds === undefined ? {} : { receipt_seconds: receiptSeconds }), exp }, env.TOKEN_SIGNING_KEY);
  const poll = await signToken('enp_', { id, approval_expires_at: exp, exp: exp + receiptSeconds }, env.TOKEN_SIGNING_KEY);
  return { enrollment_id: id, approval_url: `${env.APP_ORIGIN}/approve.html#${ticket}`, request: ticket, poll_url: `${env.APP_ORIGIN}/api/v1/enrollments/${id}?poll_token=${encodeURIComponent(poll)}`, poll_token: poll, interval: POLL_INTERVAL, expires_in: approvalSeconds };
}

export async function readTicket(env, ticket) {
  const data = await verifyToken(ticket, 'enr_', env.TOKEN_SIGNING_KEY);
  assert(data, 'invalid_enrollment', 'Enrollment request is invalid or expired', 400);
  return data;
}

/** A signed manifest ticket includes the first paid budget check in its approval quote. */
export async function enrollmentPrice(request, env) {
  const body = await readJson(request.clone(), 65536).catch(() => ({}));
  const data = typeof body.request === 'string' ? await verifyToken(body.request, 'enr_', env.TOKEN_SIGNING_KEY) : null;
  const link = data?.lineage?.home ? price('home_link') : 0;
  if (isLedgerOnly(body.aud ?? data?.aud) && !data.manifest) return link;
  return price('issue') + link + (data?.manifest ? price('app_budget_check') : 0);
}

/**
 * A challenge for Android Key Attestation: the device passes its ASCII bytes to
 * setAttestationChallenge, then sends { format: 'android-key', challenge, x5c } as the
 * enrollment request's `attestation`. Stateless, so anonymous calls cost no storage.
 */
export function attestationChallenge(env) { return createChallenge(env.TOKEN_SIGNING_KEY); }

/**
 * Step 1 of TPM attestation by EK credential activation (services/tpm-activation.js), for TPMs
 * without a Microsoft-certified attestation key: checks the EK certificate, the attestation key and
 * its certify of the device key, and answers with a secret wrapped for that TPM plus a signed
 * activation token. The device unwraps the secret with TPM2_ActivateCredential and enrolls with
 * { format: 'tpm-ek', challenge, activation, secret }. Stateless, like the challenge.
 */
export async function tpmActivation(request, env) {
  const body = await readJson(request, 32768);
  await checkChallenge(body.challenge, env.TOKEN_SIGNING_KEY);
  const result = await startTpmActivation({ ekCertificate: body.ek_certificate, ekChain: body.ek_chain ?? [], akPubArea: body.ak_pub_area, pubArea: body.pub_area, certInfo: body.cert_info, sig: body.sig, anchors: tpmEkAnchorsFor(env) });
  return tpmActivationResponse(result, { challenge: body.challenge, sign: payload => signToken(ACTIVATION_PREFIX, payload, env.TOKEN_SIGNING_KEY) });
}

/** Describe a pending enrollment for the approval page (no storage). */
export async function describeEnrollment(request, env) {
  const body = await readJson(request, 32768);
  const data = await readTicket(env, body.request);
  const audiences = await rpc(env.REGISTRY, 'global', 'get-many', { names: data.aud }).catch(error => ({ error }));
  const known = audiences.error ? null : Object.values(audiences).map(a => ({ name: a.name, description: a.description, first_party: !!a.first_party, actions: a.catalog }));
  const decision = await rpc(env.ENROLLMENTS, data.id, 'get');
  return {
    enrollment_id: data.id, device: withAttestation(data.device, data.attestation, Math.floor(Date.now() / 1000)), jkt: data.jkt, aud: data.aud, audiences: known, unknown_audiences: audiences.error ? audiences.error.message : null,
    grants: data.grants, descriptions: data.grants.map(describeGrant), lifetime_seconds: data.lifetime, return_origin: data.return_origin, expires_at: data.exp,
    requested_by: data.requested_by ?? null, shared_origin: data.requested_by ? isSharedOrigin(data.requested_by) : false,
    revocation_observers: data.revocation_observers || [], requested_account: data.requested_account || null,
    home: data.lineage?.home ? { acct: data.lineage.acct, name: data.lineage.name } : null, invited: !!data.invited, ...optional('confirm', data.confirm),
    ...optional('accepted_accounts', audiences.error ? null : acceptedAccounts(Object.values(audiences))),
    ...(data.manifest ? { manifest: data.manifest, app: readAppManifest(data.manifest, data.requested_by).app, budget_check_price_microdollars: price('app_budget_check'), joined_read_price_microdollars: price('joined_read'), budget_check_interval_seconds: DEFAULT_APP_BUDGET_INTERVAL_SECONDS } : {}),
    status: decision.status, price_microdollars: (isLedgerOnly(data.aud) && !data.manifest ? 0 : price('issue') + (data.manifest ? price('app_budget_check') : 0)) + (data.lineage?.home ? price('home_link') : 0)
  };
}

/**
 * Why approving this request, with the owner's edits, needs a recent sign-in, or null when it does
 * not. Reading the account for a day needs none (readsOnlyForADay). Approval enforces it and
 * api/readiness.js tells the page first, so the two cannot disagree.
 */
export function confirmationReason(data, body) {
  if (data.manifest) return 'approve an app with paid background budget monitoring';
  const grants = body.grants ?? data.grants;
  if (!hasDbaAction(grants) || readsOnlyForADay(grants, body.lifetime_seconds ?? data.lifetime)) return null;
  return 'approve a device with permissions on devicebasedauth.org itself (dba:*)';
}

/** The account owner approves (optionally narrowing). Session only: a person must approve. */
export async function approveEnrollment(request, env, auth) {
  const body = await readJson(request, 65536);
  const data = await readTicket(env, body.request);
  const prior = await rpc(env.ENROLLMENTS, data.id, 'get');
  assert(prior.status === 'pending', 'already_decided', `This enrollment was already ${prior.status}`, 409);
  assert(!data.requested_account || data.requested_account === auth.account, 'account_mismatch', `This request can only be approved by account ${data.requested_account}, and you are signed in to ${auth.account}`, 409);
  const reason = confirmationReason(data, body);
  if (reason) requireRecentSignIn(auth, reason);
  let appOptions = {};
  if (data.manifest) {
    const approved = approveManifest(data.manifest, data.requested_by, body);
    const action = body.app_budget_action ?? 'revoke';
    assert(action === 'revoke' || (action === 'unconfirm' && body.confirm), 'invalid_manifest', 'Choose revoke, or unconfirm with a confirmation gate');
    await rpc(env.ACCOUNTS, auth.account, 'app-budget-consent', { aud: approved.aud });
    await Promise.all(approved.aud.map(name => requireServiceOptIn(env, JOINED_SITES.find(site => site.name === name), AbortSignal.timeout(3000), { credentialSpend: true })));
    const interval = body.app_budget_interval_seconds ?? DEFAULT_APP_BUDGET_INTERVAL_SECONDS;
    assert([HOUR_SECONDS, DAY_SECONDS].includes(interval), 'invalid_manifest', 'Choose hourly or daily budget checks');
    appOptions = { app: approved.app, appBudget: { limit_microdollars: approved.budget_microdollars, action, interval_seconds: interval } };
  }
  // Reading the account for a day needs no recent sign-in, but then the day is final: renewing
  // must not stretch it (max_exp).
  const now = Date.now();
  const readOnly = hasDbaAction(body.grants ?? data.grants) && !recentlySignedIn(auth) && readsOnlyForADay(body.grants ?? data.grants, body.lifetime_seconds ?? data.lifetime);
  const issued = await reinstatingIssue(auth, reinstate => issueCredential(env, auth.account, {
    public_jwk: data.jwk, device: { ...data.device, ...(body.device_name ? { name: body.device_name } : {}) },
    aud: body.aud ?? data.aud, grants: body.grants ?? data.grants, lifetime_seconds: body.lifetime_seconds ?? data.lifetime, ...(body.confirm ? { confirm: body.confirm } : {}), ...(body.relay ? { relay: body.relay } : {})
  }, { source: 'enrollment', chargeId: `enroll-${data.id}`, freeLedger: isLedgerOnly(body.aud ?? data.aud) && !data.manifest, attestation: data.attestation, ...(data.lineage ? { lineage: data.lineage } : {}), reinstate, observers: data.revocation_observers, ...(data.requested_by ? { requestedBy: data.requested_by } : {}), ...(readOnly ? { maxExp: Math.floor(now / 1000) + READ_ONLY_SECONDS, now } : {}), ...appOptions }));
  await rpc(env.ENROLLMENTS, data.id, 'put', { keep_seconds: data.receipt_seconds, result: { status: 'approved', credential: issued.credential, cid: issued.cid, device_id: issued.device_id, account: auth.account } });
  return { status: 'approved', credential: issued.credential, cid: issued.cid, device_id: issued.device_id, return_origin: data.return_origin, ...(data.requested_by ? { requested_by: data.requested_by } : {}), enrollment_id: data.id, cost_microdollars: issued.charged, balance_microdollars: issued.balance_microdollars };
}

export async function denyEnrollment(request, env) {
  const body = await readJson(request, 65536);
  const data = await readTicket(env, body.request);
  await rpc(env.ENROLLMENTS, data.id, 'put', { keep_seconds: data.receipt_seconds, result: { status: 'denied' } });
  return { status: 'denied', enrollment_id: data.id, return_origin: data.return_origin };
}

/** Device polls with its poll token until the owner approves or denies. */
export async function pollEnrollment(route, request, env) {
  const token = new URL(request.url).searchParams.get('poll_token');
  const data = await verifyToken(token || '', 'enp_', env.TOKEN_SIGNING_KEY);
  assert(data && data.id === route.params.id, 'invalid_poll_token', 'Invalid or expired poll token', 401);
  const result = await rpc(env.ENROLLMENTS, data.id, 'get');
  if (result.status === 'pending' && (data.approval_expires_at ?? data.exp - HOUR_SECONDS) < Math.floor(Date.now() / 1000)) return { status: 'expired', interval: POLL_INTERVAL };
  const { account: _account, ...visible } = result;
  return { ...visible, interval: POLL_INTERVAL };
}

