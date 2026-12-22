import { checkGrantAddressListUris } from './address-lists.js';
import { checkGrantNamedListUris } from './named-lists.js';
import { assert } from '../utils/errors.js';
import { acceptsGrantor } from '../../packages/verify/src/grantors.js';
import { deviceKeyId } from '../../packages/verify/src/device-key.js';
import { rpc } from '../utils/rpc.js';
import { randomId, derivedId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { validateGrants, actionNamespace, grantsNarrow, isNarrowing, grantsNeedVersion2, GATE_LIMITS } from '../../packages/verify/src/grants.js';
import { jwkThumbprint, publicJwk, verifyJws, decodeJws, sha256b64u } from '../../packages/verify/src/jose.js';
import { signCredential, signAccessToken } from '../../packages/verify/src/issuer.js';
import { inspectCredential } from '../../packages/verify/src/credential.js';
import { requestedSubjects } from '../../packages/verify/src/subjects.js';
import { activeSigner, issuerName, statusUri } from './issuer.js';
import { subjectClaimsFor } from './identities.js';
import { cleanRelay } from './relays.js';
import { homeLink, checkHomeRules, recordHeld, renewHeld } from './home-links.js';
import { MINUTE, DAY_SECONDS } from '../utils/time.js';

const DEVICE_KINDS = ['browser', 'phone', 'desktop', 'server', 'cli', 'agent', 'iot', 'workload', 'other'];
const KEY_PROTECTION = ['webcrypto-nonextractable', 'secure-enclave', 'android-keystore', 'tpm', 'os-keychain', 'software'];
export const LIFETIME = Object.freeze({ min: 300, max: 400 * DAY_SECONDS, default: 30 * DAY_SECONDS });
const ACCESS_TOKEN_SECONDS = 600;
const SHARDS = env => Math.max(1, Number(env.STATUS_SHARDS) || 16);

/** Clean device metadata for display. Names are plain text; control characters are removed. */
export function cleanDevice(device = {}) {
  const name = String(device.name ?? 'Unnamed device').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100) || 'Unnamed device';
  const kind = DEVICE_KINDS.includes(device.kind) ? device.kind : 'other';
  const key_protection = KEY_PROTECTION.includes(device.key_protection) ? device.key_protection : 'software';
  return { name, kind, key_protection };
}

const ATTESTED_KEY_PROTECTION = { 'android-key': 'android-keystore', 'apple-appattest': 'secure-enclave', tpm: 'tpm' };

/** The device claim with a verified attestation (which also settles key_protection). */
export function withAttestation(device, attestation, at) {
  if (!attestation) return device;
  return { ...device, key_protection: ATTESTED_KEY_PROTECTION[attestation.format] ?? device.key_protection, attestation: { ...attestation, verified_at: at } };
}

/** The device claim without attestation, for a credential moved to a key nobody attested. */
function withoutAttestation(device) {
  if (!device?.attestation) return device;
  const { attestation: _attestation, ...rest } = device;
  return rest;
}

/** Validate a P-256 public key. */
export function cleanJwk(jwk) {
  try { return publicJwk(jwk); } catch { assert(false, 'invalid_key', 'public_jwk must be a P-256 public JWK'); }
}

/**
 * Refuse audiences whose owner lets only some accounts issue credentials naming them
 * (grantable_by, todo/device_principals.md DP1). Naming the audience at all is refused, not only
 * its actions: a site may accept any credential naming it to identify the account.
 */
function checkGrantors(records, account) {
  for (const record of records) {
    assert(acceptsGrantor(record, account), 'grantor_not_accepted', `${record.name} accepts credentials only from accounts its owner chose; ask its owner to issue this device a credential (spec/grantors.md)`, 403, { audience: record.name });
  }
}

/**
 * Validate audiences, grants and lifetime against the registry. Every action must belong to the
 * namespace of one of the credential's audiences, and must be in that audience's catalog
 * (or be a wildcard within the namespace).
 */
/**
 * A credential's confirm block (spec/credential.md §3, §9): it authenticates only while its device
 * holds a confirmation from these gates no older than every_s seconds.
 */
export function cleanConfirm(confirm) {
  if (confirm === undefined || confirm === null) return null;
  assert(confirm && typeof confirm === 'object' && !Array.isArray(confirm) && Object.keys(confirm).every(k => ['gates', 'every_s', 'net'].includes(k)), 'invalid_confirm', 'confirm must be { gates, every_s, net? }');
  assert(Number.isSafeInteger(confirm.every_s) && confirm.every_s >= 300 && confirm.every_s <= 7 * DAY_SECONDS, 'invalid_confirm', 'confirm.every_s must be an integer from 300 to 604,800 seconds');
  const problems = validateGrants([{ actions: ['x:y'], require: { gates: confirm.gates } }]).map(p => p.replace('grants[0].require.gates', 'confirm.gates'));
  assert(!problems.length, 'invalid_confirm', problems.join('; '));
  assert(!confirm.gates.some(e => e.timeout_s > GATE_LIMITS.maxTimeout), 'invalid_confirm', `confirm.gates: an entry waits at most ${GATE_LIMITS.maxTimeout} s (one day)`);
  return { gates: confirm.gates.map(e => ({ any: [...e.any], ...(e.timeout_s !== undefined ? { timeout_s: e.timeout_s } : {}), ...(e.on_timeout !== undefined ? { on_timeout: e.on_timeout } : {}), ...(e.min_wait_s !== undefined ? { min_wait_s: e.min_wait_s } : {}) })), every_s: confirm.every_s, ...(confirm.net !== undefined ? { net: cleanConfirmNet(confirm.net) } : {}) };
}

/**
 * confirm.net (B10 N8): where and how close the device must be to refresh its confirmation,
 * checked on the confirm request itself. Only net.client with literal cidrs, DNS names and
 * latency: named lists, address webhooks and relays are not checked on this route.
 */
function cleanConfirmNet(net) {
  const problems = validateGrants([{ actions: ['x:y'], net }]).map(p => p.replace(/grants\[0\]\.net|grant\.net/g, 'confirm.net'));
  assert(!problems.length, 'invalid_confirm', problems.join('; '));
  const client = net.client;
  assert(client && net.server === undefined, 'invalid_confirm', 'confirm.net takes only client (the device\'s side of the confirm request)');
  const a = client.addresses;
  assert(client.route === undefined && !a?.lists && !a?.webhook && a?.of === undefined, 'invalid_confirm', 'confirm.net.client supports addresses.cidrs, addresses.dns and latency (not lists, webhook, of or route)');
  return JSON.parse(JSON.stringify(net));
}

/** Refuse what a grant cannot ask for by hand, and limits devicebasedauth.org cannot keep on its own actions. */
function checkReservedGrants(grants, confirm) {
  // require.confirmation is set by issuance from the credential's confirm block, never by hand.
  for (const [i, grant] of grants.entries()) {
    assert(grant.require?.confirmation === undefined, 'invalid_grants', `grants[${i}]: require.confirmation is set from the credential's confirm block; send confirm: { gates, every_s } instead`);
  }
  // devicebasedauth.org checks dba:* grants itself, per request, with no counters or approvals.
  for (const [i, grant] of grants.entries()) {
    if (!grant.actions.some(a => a === '*' || a.startsWith('dba:'))) continue;
    assert(grant.limits?.uses === undefined && !grant.require?.step_up && !grant.require?.gates, 'invalid_grants', `grants[${i}]: dba:* actions cannot have limits.uses, require.step_up or require.gates; put them in a grant of their own without these`);
    assert(!confirm, 'invalid_confirm', `grants[${i}]: a credential with dba:* actions cannot need confirmation (devicebasedauth.org checks those per request); issue it separately`);
  }
}

/** Every action must be in the catalog of one of the credential's audiences (`namespaces`: namespace → audience). */
function checkCatalogActions(grants, namespaces) {
  for (const [i, grant] of grants.entries()) for (const action of grant.actions) {
    const audience = namespaces.get(actionNamespace(action));
    assert(audience, 'invalid_grants', `grants[${i}]: "${action}" is not in the namespace of any listed audience (${[...namespaces.keys()].join(', ')})`);
    const known = action.endsWith(':*') || audience.catalog.some(c => c.action === action);
    assert(known, 'invalid_grants', `grants[${i}]: "${action}" is not in ${audience.name}'s action catalog`);
  }
}

/**
 * Audience gate policies (spec/evaluation.md §3.8): a grant naming an action whose catalog entry
 * requires gates must have them. The kinds of its gates are checked in the account, which holds
 * them (AccountDO store-credential). Wildcard grants are not refused here; /authorize answers
 * gate_required for the gated actions they cover.
 */
function gatePoliciesFor(grants, namespaces) {
  const policies = [];
  for (const [i, grant] of grants.entries()) for (const action of grant.actions) {
    const policy = namespaces.get(actionNamespace(action))?.catalog.find(c => c.action === action)?.gates;
    if (!policy?.require) continue;
    assert(grant.require?.gates || grant.require?.step_up, 'gate_required', `grants[${i}]: ${action} requires gates${policy.kinds ? ` of kind ${policy.kinds.join(' or ')}` : ''} (${actionNamespace(action)}'s policy); add require.gates`, 400, { grant_index: i, action, policy });
    policies.push({ grant_index: i, action, kinds: policy.kinds ?? null });
  }
  return policies;
}

export async function validateIssue(env, { aud, grants, lifetime_seconds, confirm: request_confirm }, account) {
  if (typeof account !== 'string' || !account) throw new Error('validateIssue needs the issuing account');
  assert(Array.isArray(aud) && aud.length >= 1 && aud.length <= 8 && aud.every(a => typeof a === 'string'), 'invalid_audience', 'aud must list 1–8 audience names');
  const audiences = await rpc(env.REGISTRY, 'global', 'get-many', { names: [...new Set(aud)] });
  checkGrantors(Object.values(audiences), account);
  const problems = validateGrants(grants);
  assert(!problems.length, 'invalid_grants', problems.join('; '));
  checkGrantAddressListUris(env, grants);
  checkGrantNamedListUris(env, grants);
  checkReservedGrants(grants, request_confirm);
  const namespaces = new Map(Object.values(audiences).map(a => [a.namespace, a]));
  checkCatalogActions(grants, namespaces);
  const gatePolicies = gatePoliciesFor(grants, namespaces);
  const lifetime = lifetime_seconds ?? LIFETIME.default;
  assert(Number.isSafeInteger(lifetime) && lifetime >= LIFETIME.min && lifetime <= LIFETIME.max, 'invalid_lifetime', `lifetime_seconds must be ${LIFETIME.min}–${LIFETIME.max}`);
  return { aud: [...new Set(aud)], grants, lifetime, audiences, gatePolicies, confirm: cleanConfirm(request_confirm) };
}

// Shards this isolate has seen full. A shard never empties (indexes are not reused), so once full
// it is skipped for good instead of costing every later issuance an extra DO request.
const fullShards = new Set();

/** Allocate a never-reused revocation index for a credential. */
export async function allocateStatus(env) {
  const shards = SHARDS(env); const first = Math.floor(Math.random() * shards);
  for (let i = 0; i < shards; i++) {
    const shard = (first + i) % shards;
    const name = `${env.STATUS_ORIGIN ?? ''}#${shard}`;
    if (fullShards.has(name)) continue;
    try { return { ...(await rpc(env.STATUS, `shard-${shard}`, 'allocate', { shard })), uri: statusUri(env, shard) }; }
    catch (error) { if (error.code !== 'shard_full') throw error; fullShards.add(name); }
  }
  assert(false, 'capacity', 'All status list shards are full; raise STATUS_SHARDS', 503);
}

/**
 * For each grant of a delegated credential, the index of the parent grant whose usage counter it
 * must share, or null for its own. A delegated grant has to copy its parent's `limits.uses`
 * (isNarrowing), and with a counter of its own every delegate would get the whole limit again.
 * A grant that also narrows a parent grant without a use limit keeps its own counter: the parent
 * could do as much itself. Returns undefined when no grant needs to share.
 * @param {object[]} grants the delegated credential's grants
 * @param {object[]} parentGrants the delegating credential's grants
 * @returns {(number|null)[]|undefined}
 */
export function sharedUsage(grants, parentGrants) {
  const from = grants.map(grant => {
    if (!grant.limits?.uses) return null;
    const covering = parentGrants.map((parent, i) => isNarrowing(grant, parent) ? i : -1).filter(i => i >= 0);
    if (covering.some(i => !parentGrants[i].limits?.uses)) return null;
    return covering.length ? covering[0] : null;
  });
  return from.some(i => i !== null) ? from : undefined;
}

/** Refuse early (before allocating or signing) when the balance cannot cover the price. */
export async function requireFunds(env, account, amount) {
  // Renews the account's tally lease when it does not cover `amount` (402 if tally refuses).
  await rpc(env.ACCOUNTS, account, 'require-funds', { amount });
}

/** The fields that have a value, for optional claims and record members. */
const present = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value));

/** What a stored credential's record keeps of why and how it was issued. */
const issuedFor = ({ watched, requestedBy, app, appBudget, confirm, maxExp, parentCid, now }) => ({
  ...present({ revocation_observers: watched, requested_by: requestedBy, app, app_budget: app && { ...appBudget, prepaid: true, state: 'pending', next_check_at: now + 1000 } }),
  ...(confirm ? { confirm, confirmed_until: null } : {}), ...present({ max_exp: maxExp, parent_cid: parentCid })
});

/**
 * With a caller's charge id (Idempotency-Key, an enrollment's id) a retry gets the first
 * credential back; the fingerprint tells a retry from a different request reusing the key.
 */
const requestFingerprint = ({ jkt, aud, grants, lifetime, device, relay, parentCid = null, observers, app, appBudget }) => sha256b64u(JSON.stringify({
  jkt, aud, grants, lifetime, device, ...present({ relay }), parentCid, ...present({ observers }), ...(app ? { app, appBudget } : {})
}));

/**
 * A confirm block makes every grant need a current confirmation, so verifiers that do not know
 * confirmations deny the credential instead of ignoring the block (spec/credential.md §3).
 */
const needConfirmation = grants => grants.map(g => ({ ...g, require: { ...g.require, confirmation: true } }));

/** The first check of an app's budget is prepaid with its credential. */
const budgetCheckPrice = appBudget => appBudget ? price('app_budget_check') : 0;

const confirmGates = confirm => (confirm?.gates ?? []).flatMap(e => e.any);

/** The answer to a retry: the credential the first try stored. */
const replayedIssue = stored => ({ credential: stored.jws, cid: stored.cid, device_id: stored.device_id, payload: inspectCredential(stored.jws).payload, charged: 0, balance_microdollars: stored.balance_microdollars, replay: true });

/**
 * What issuing charges: the price of `op` (a workload exchange, VX5, has one of its own), and
 * home_link on top for a link home. Free are a recovery onto a new device (`free`, api/recovery.js),
 * so an empty balance never locks anyone out, and a sign-in to tally and nothing else
 * (`freeLedger`, first-party.js; the account bounds how many a day). Linking is paid even then.
 */
const issuePrice = ({ free, freeLedger, op, home }) => (free || freeLedger ? 0 : price(op)) + (home ? price('home_link') : 0);

function checkObservers(observers, aud) {
  assert(Array.isArray(observers) && observers.length <= 1 && observers.every(name => ['cronly.org', 'subetha.us'].includes(name)) && new Set([...aud, ...observers]).size <= 8, 'invalid_observer', 'Invalid first-party revocation observer');
}

/** A delegated credential stays within its delegator's audiences, grants and linked identities. */
function checkDelegation({ aud, grants, asked }, { parentAud, parentGrants }) {
  // Audiences bound a credential as much as grants do: a site may accept any credential naming it
  // to identify the account, so a delegate cannot name a site its delegator could not.
  if (parentAud) assert(aud.every(a => parentAud.includes(a)), 'not_narrower', `aud must be within the delegating credential's audiences (${parentAud.join(', ')})`, 403);
  if (!parentGrants) return;
  assert(grantsNarrow(grants, parentGrants), 'not_narrower', 'A device can only issue credentials whose grants are narrower than its own (same constraints, covered actions and resources)', 403);
  // Subject claims show a site who the owner is, so only the owner's own approval adds one: a
  // delegate may ask only for providers its delegator's credential already carries.
  assert(asked.every(p => requestedSubjects(parentGrants).includes(p)), 'not_narrower', 'A delegated credential can carry only the linked identities its delegating credential carries', 403);
}

/** The claims a new credential signs. */
function issuedClaims(env, { account, cid, deviceId, jkt, dk, home, aud, grants, device, iat, exp, status, subjects, watched, requestedBy, app, appBudget, confirm, workload }) {
  return {
    iss: issuerName(env), sub: deviceId, acct: account, aud, cid, jti: `${cid}.1`, iat, nbf: iat, exp, cnf: { jkt }, dk, ...present({ home }), device, grants, status: { status_list: { idx: status.idx, uri: status.uri } }, ver: grantsNeedVersion2(grants) ? 2 : 1,
    ...present({ revocation_observers: watched, requested_by: requestedBy, app: app && { ...app, budget_usd_per_month: appBudget.limit_microdollars / 1e6 }, confirm, wl: workload }), ...subjects?.claims
  };
}

/** What the account stores about it. */
function issuedRecord(payload, credential, { account, cid, deviceId, jkt, dk, home, aud, grants, lifetime, device, iat, exp, status, source, subjects, watched, requestedBy, app, appBudget, confirm, maxExp, parentCid, parentGrants, now }) {
  return {
    cid, jti: payload.jti, version: 1, device_id: deviceId, jkt, dk, ...(home ? { home, issuer_acct: account } : {}), aud, grants, lifetime, device, iat, exp, status, jws: credential, source,
    ...issuedFor({ watched, requestedBy, app, appBudget, confirm, maxExp, parentCid, now }), ...present({ usage_from: parentGrants && sharedUsage(grants, parentGrants), subject_identities: subjects?.ids })
  };
}

/**
 * Issue a credential: validate, check funds, allocate a status index, sign, then charge and store
 * atomically in the account. Returns { credential, cid, payload, charged }.
 */
export async function issueCredential(env, account, request, { source, chargeId, parentGrants, parentAud, maxExp, parentCid, enrollmentToken, attestation, app, appBudget, observers = [], requestedBy, reinstate = false, free = false, freeLedger = false, op = 'issue', workload, lineage, now = Date.now() }) {
  const jwk = cleanJwk(request.public_jwk);
  // `attestation` comes only from a verified key attestation (services/attestation.js), never
  // from a request body: cleanDevice drops anything else the caller put in device.
  const validated = await validateIssue(env, request, account);
  const { aud, lifetime, gatePolicies, confirm } = validated;
  // A relay's egress (B10 N5) is the owner's word, beside the device claim the device sent.
  const relay = cleanRelay(request.relay, validated.grants, { delegated: !!parentGrants, workload: !!workload });
  const device = withAttestation({ ...cleanDevice(request.device), ...(relay ? { relay } : {}) }, attestation, Math.floor(now / 1000));
  checkObservers(observers, aud);
  const grants = confirm ? needConfirmation(validated.grants) : validated.grants;
  const asked = requestedSubjects(grants);
  checkDelegation({ aud, grants, asked }, { parentAud, parentGrants });
  assert(!asked.length || !workload, 'invalid_grants', 'Workload credentials cannot carry linked identities');
  const jkt = await jwkThumbprint(jwk);
  const dk = await lineageDeviceKeyId(env, jkt, lineage);
  // An optional link to the device's home account (spec/home-links.md), whose rules may refuse.
  const home = homeLink(lineage, account);
  if (home) await checkHomeRules(env, home, { dk, aud, grants });
  const amount = issuePrice({ free, freeLedger, op, home });
  if (amount) await requireFunds(env, account, amount + budgetCheckPrice(appBudget));
  const subjects = asked.length ? await subjectClaimsFor(env, account, asked) : null;
  const status = await allocateStatus(env);
  const cid = randomId('crd'); const deviceId = await derivedId('dev', account, jkt);
  const iat = Math.floor(now / 1000);
  const exp = Math.min(iat + lifetime, maxExp ?? Infinity);
  assert(exp > iat + 60, 'parent_expiring', 'The delegating credential expires too soon to issue from', 409);
  const watched = observers.length ? observers : null;
  const issued = { account, cid, deviceId, jkt, dk, home, aud, grants, lifetime, device, iat, exp, status, source, subjects, watched, requestedBy, app, appBudget, confirm, workload, maxExp, parentCid, parentGrants, now };
  const payload = issuedClaims(env, issued);
  const credential = await signCredential(payload, await activeSigner(env));
  const record = issuedRecord(payload, credential, issued);
  const fingerprint = chargeId && await requestFingerprint({ jkt, aud, grants, lifetime, device: cleanDevice(request.device), relay, parentCid, observers: watched, app, appBudget });
  const stored = await rpc(env.ACCOUNTS, account, 'store-credential', { record, extra_gates: confirmGates(confirm), gate_policies: gatePolicies, device: { id: deviceId, jkt, public_jwk: jwk, ...device }, price: amount, ...present({ free_ledger: freeLedger, enrollment_token: enrollmentToken }), charge_id: chargeId || `issue-${cid}`, fingerprint, reinstate, source, now });
  if (home) await recordHeld(env, home, { account, cid: stored.duplicate ? stored.cid : cid, dk, aud, grants, exp });
  if (stored.duplicate) return replayedIssue(stored);
  return { credential, cid, device_id: deviceId, payload, charged: stored.charged, balance_microdollars: stored.balance_microdollars };
}

/**
 * The device key id a new credential carries (spec/credential.md §3): its key's own, or, when the
 * enrollment presented a current credential for the same key from any account (`lineage`, checked
 * when the request was read), that credential's, so a device keeps one id after rotating.
 */
async function lineageDeviceKeyId(env, jkt, lineage) {
  if (!lineage) return deviceKeyId(jkt);
  const held = await rpc(env.ACCOUNTS, lineage.acct, 'credential-status', { cid: lineage.cid });
  assert(held.exists && !held.revoked && held.jkt === jkt, 'invalid_prior_credential', 'prior_credential must be a current, unrevoked credential for this device\'s key; send the latest one, or leave it out', 409);
  return lineage.dk;
}

/** The new key of a rotation, proved by a fresh dba-rotate+jwt over this credential's id. */
async function rotatedKey(proof, cid, now) {
  let decoded;
  try { decoded = decodeJws(proof); } catch { assert(false, 'invalid_key_proof', 'new_key_proof is not a JWS'); }
  assert(decoded.header.typ === 'dba-rotate+jwt' && decoded.header.jwk, 'invalid_key_proof', 'new_key_proof must have typ dba-rotate+jwt and the new jwk');
  const jwk = cleanJwk(decoded.header.jwk);
  assert(await verifyJws(proof, jwk), 'invalid_key_proof', 'new_key_proof signature does not verify');
  assert(decoded.payload.cid === cid && Math.abs(decoded.payload.iat - now / 1000) <= 120, 'invalid_key_proof', 'new_key_proof must name this credential and be fresh');
  return jwk;
}

/**
 * Renew the presenting device's credential, optionally rotating to a new key.
 * Rotation needs a JWS (typ dba-rotate+jwt) over { cid, iat } signed by the NEW key with its JWK
 * in the header, in addition to the DPoP proof from the old key that authenticated the request.
 */
export async function renewCredential(env, device, body, now = Date.now()) {
  const { payload } = device;
  const account = payload.acct;
  const record = await rpc(env.ACCOUNTS, account, 'credential-status', { cid: payload.cid, with_jws: !!device.recovery });
  assert(record.exists && !record.revoked, 'revoked', 'Credential has been revoked', 403);
  assert(record.jti === payload.jti, 'superseded', 'Present the current version of the credential to renew it', 409);
  // Recovery renewal (credential signed by a withdrawn issuer key): whoever leaked the key can sign
  // anything, so only the exact credential DBA issued and stored is renewed. Byte equality, not
  // claims: a forgery reusing a real cid and jti with wider grants is refused.
  if (device.recovery) assert(record.jws === device.credential, 'unknown_credential', 'This credential is not the one devicebasedauth.org issued; enroll the device again', 403);
  // A credential that needs confirmation renews (or rotates) only while it holds one (plan §3.4).
  assert(!record.confirm || record.confirmed_until > now, 'confirmation_required', `Confirm this credential first (POST /api/v1/credentials/${payload.cid}/confirm)`, 403);
  // A site whose owner has since limited who may issue credentials for it (grantable_by) is not
  // renewed for other accounts: the credential runs out at its exp.
  checkGrantors(Object.values(await rpc(env.REGISTRY, 'global', 'get-many', { names: payload.aud })), account);
  let rotation = null; let jkt = record.jkt; let status = record.status; let deviceId = record.device_id;
  if (body.new_key_proof) {
    const newJwk = await rotatedKey(body.new_key_proof, payload.cid, now);
    jkt = await jwkThumbprint(newJwk);
    assert(jkt !== record.jkt, 'invalid_key_proof', 'The new key must differ from the current key');
    deviceId = await derivedId('dev', account, jkt);
    status = await allocateStatus(env);
    // The attestation vouched for the old key only.
    rotation = { device: { ...withoutAttestation(record.device), id: deviceId, jkt, public_jwk: newJwk } };
  }
  const amount = price(rotation ? 'issue' : 'renew');
  // A recovery renewal without rotation is free (AccountDO.op_renew); do not refuse it for funds.
  if (!device.recovery || rotation) await requireFunds(env, account, amount);
  const iat = Math.floor(now / 1000);
  const version = Number(payload.jti.split('.').at(-1)) + 1;
  // Delegated credentials never outlive the credential that issued them.
  const exp = Math.min(iat + record.lifetime, record.max_exp ?? Infinity);
  assert(exp > iat + 60, 'parent_expiring', 'This credential cannot be renewed past the end set when it was issued (the expiry of the credential that delegated it, or 24 hours for read-only access approved without a confirmation)', 409);
  // A credential linked to its device's home account renews only while the home rules allow it.
  if (record.home) await renewHeld(env, record.home, { account, cid: payload.cid, dk: record.dk ?? payload.dk, aud: payload.aud, grants: payload.grants, exp });
  // The device key id stays through rotation; a credential issued before ids existed takes the
  // id of the key it was issued for.
  const dk = record.dk ?? payload.dk ?? deviceKeyId(record.jkt);
  const next = { ...payload, ...(rotation && payload.device ? { device: withoutAttestation(payload.device) } : {}), dk, sub: deviceId, jti: `${payload.cid}.${version}`, iat, nbf: iat, exp, cnf: { jkt }, status: { status_list: { idx: status.idx, uri: status.uri } } };
  const credential = await signCredential(next, await activeSigner(env));
  const update = { jti: next.jti, version, iat, exp: next.exp, jws: credential, dk, ...(rotation ? { jkt, device_id: deviceId, status } : {}) };
  const result = await rpc(env.ACCOUNTS, account, 'renew', { cid: payload.cid, from_jti: payload.jti, update, price: amount, charge_id: `renew-${next.jti}`, rotation, ...(device.recovery ? { recovery: true } : {}), now });
  return { credential, cid: payload.cid, jti: next.jti, exp: next.exp, rotated: !!rotation, ...(device.recovery ? { recovered: true } : {}), charged: result.charged, balance_microdollars: result.balance_microdollars };
}

/**
 * Exchange a device credential (already authenticated with its proof) for a short-lived bearer
 * access token for one audience, carrying only the grants in that audience's namespace.
 */
export async function exchangeToken(env, device, { audience }, now = Date.now()) {
  const { payload } = device;
  assert(typeof audience === 'string' && payload.aud.includes(audience), 'invalid_audience', 'audience must be one of the credential\'s audiences');
  const registered = await rpc(env.REGISTRY, 'global', 'get', { name: audience });
  assert(registered.accept_access_tokens !== false, 'access_tokens_refused', `${audience} does not accept access tokens`, 403);
  checkGrantors([registered], payload.acct);
  // A token never outlives the confirmation its credential holds, so it carries no confirmation
  // requirement of its own (it has no device key to bind a confirmation to).
  const confirmedUntil = confirmationUntil(device, now);
  const grants = payload.grants.map(g => {
    const out = { ...g, actions: g.actions.filter(a => actionNamespace(a) === registered.namespace) };
    if (g.require?.confirmation) { const require = withoutConfirmation(g.require); if (require) out.require = require; else delete out.require; }
    return out;
  }).filter(g => g.actions.length);
  assert(grants.length, 'no_grants', `The credential has no grants for ${audience}`);
  const paid = await rpc(env.ACCOUNTS, payload.acct, 'charge', { kind: 'token', amount: price('token'), aggregate: true, now });
  const iat = Math.floor(now / 1000);
  const exp = Math.min(iat + ACCESS_TOKEN_SECONDS, payload.exp, Math.floor(confirmedUntil / 1000));
  // Subject claims follow the grants: only those the audience's grants still ask for.
  const subjectClaims = Object.fromEntries(requestedSubjects(grants).map(p => [`sub_${p}`, payload[`sub_${p}`]]));
  const token = { iss: payload.iss, sub: payload.sub, acct: payload.acct, aud: [audience], cid: payload.cid, jti: randomId('tok'), iat, nbf: iat, exp, ...(payload.dk ? { dk: payload.dk } : {}), ...(payload.home ? { home: payload.home } : {}), device: payload.device, grants, status: payload.status, ver: payload.ver, ...subjectClaims };
  return { access_token: await signAccessToken(token, await activeSigner(env)), token_type: 'Bearer', expires_in: exp - iat, audience, cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
}

/** require without its confirmation member (undefined when nothing is left). */
function withoutConfirmation(require) {
  const { confirmation: _c, ...rest } = require;
  return Object.keys(rest).length ? rest : undefined;
}

/**
 * Until when a presenting device's credential is confirmed (ms; Infinity when it needs no
 * confirmation). Throws 403 confirmation_required when it needs one and holds none.
 */
export function confirmationUntil(device, now = Date.now()) {
  if (!device.confirmation?.required) return Infinity;
  assert(device.confirmation.until > now + MINUTE, 'confirmation_required', `This credential needs a current confirmation (POST /api/v1/credentials/${device.payload.cid}/confirm)`, 403);
  return device.confirmation.until;
}

