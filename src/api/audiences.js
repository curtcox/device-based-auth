import { assert, readJson, ApiError } from '../utils/errors.js';
import { cleanRedirectUri } from '../auth/known-clients.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { AUDIENCE_NAME } from '../durable-objects/registry/audiences.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { authenticate } from '../auth/middleware.js';
import { canAccess, paysForReads, grantSpendCap } from '../auth/scopes.js';
import { cleanWebhookUrl, signEvent, postEvent } from '../services/webhooks.js';
import { GATE_KINDS } from '../../packages/verify/src/grants.js';
import { publicJwk } from '../../packages/verify/src/jose.js';
import { ACCOUNT_ID, GRANTOR_LIMIT } from '../../packages/verify/src/grantors.js';
import { cleanAudienceConnector, clearConnectorSiteCache } from '../services/audience-connectors.js';
import { checkDomainProof, domainProofInstructions, domainProofUrl } from '../services/domain-proof.js';

const ACTION_SUFFIX = /^[a-z0-9_.-]{1,64}(?::[a-z0-9_.-]{1,64})*$/;

function cleanCatalog(namespace, catalog) {
  assert(Array.isArray(catalog) && catalog.length >= 1 && catalog.length <= 200, 'invalid_catalog', 'catalog must list 1–200 actions');
  const seen = new Set();
  return catalog.map((entry, i) => {
    const action = String(entry?.action ?? '');
    assert(action.startsWith(`${namespace}:`) && ACTION_SUFFIX.test(action.slice(namespace.length + 1)), 'invalid_catalog', `catalog[${i}].action must look like "${namespace}:verb"`);
    assert(!seen.has(action), 'invalid_catalog', `catalog[${i}] duplicates ${action}`); seen.add(action);
    const gates = entry.gates === undefined || entry.gates === null ? undefined : cleanGatePolicy(entry.gates, `catalog[${i}].gates`);
    return { action, description: String(entry.description ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 300), ...(gates ? { gates } : {}) };
  });
}

/**
 * An action's gate policy (spec/evaluation.md §3.8): `require` gates (of `kinds`, if listed) on
 * every grant used for it, and `fail_open: false` to refuse allows by timeout.
 */
function cleanGatePolicy(policy, path) {
  assert(policy && typeof policy === 'object' && !Array.isArray(policy), 'invalid_catalog', `${path} must be an object`);
  for (const key of Object.keys(policy)) assert(['require', 'kinds', 'fail_open'].includes(key), 'invalid_catalog', `${path}.${key} is not a gate policy member (require, kinds, fail_open)`);
  assert(policy.require === undefined || typeof policy.require === 'boolean', 'invalid_catalog', `${path}.require must be true or false`);
  assert(policy.fail_open === undefined || typeof policy.fail_open === 'boolean', 'invalid_catalog', `${path}.fail_open must be true or false`);
  const kinds = policy.kinds;
  assert(kinds === undefined || (Array.isArray(kinds) && kinds.length >= 1 && kinds.every(k => GATE_KINDS.includes(k)) && new Set(kinds).size === kinds.length), 'invalid_catalog', `${path}.kinds must list different gate kinds from ${GATE_KINDS.join(', ')}`);
  assert(kinds === undefined || policy.require === true, 'invalid_catalog', `${path}.kinds only applies with require: true`);
  const clean = {};
  if (policy.require) clean.require = true;
  if (kinds) clean.kinds = [...kinds];
  if (policy.fail_open === false) clean.fail_open = false;
  return Object.keys(clean).length ? clean : undefined;
}

/**
 * OpenID Connect redirect URIs: https, or http on a loopback address, as for MCP clients. Any other
 * scheme is refused: the consent page navigates to the redirect, so `javascript://localhost/…`
 * (which once passed a hostname-only check) would run script on devicebasedauth.org itself.
 */
function cleanRedirects(uris = []) {
  assert(Array.isArray(uris) && uris.length <= 10, 'invalid_redirect_uris', 'redirect_uris must list at most 10 URLs');
  return uris.map(uri => {
    try { return cleanRedirectUri(uri); } catch (error) { if (error instanceof ApiError) assert(false, 'invalid_redirect_uris', `${String(uri).slice(0, 100)}: ${error.message}`); throw error; }
  });
}

/** POST …/domain-proof: the challenge to publish before registering an audience. */
export function audienceDomainProofStart(route, env, auth) {
  return domainProofInstructions(env, route.params.name, auth.account);
}

/** POST …/domain-proof/verify: check the published challenge (charged as a read). */
export async function audienceDomainProofVerify(route, env, auth) {
  const hostname = route.params.name;
  domainProofUrl(env, hostname);
  const paid = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'read', amount: price('read'), aggregate: true });
  return { ...await checkDomainProof(env, hostname, auth.account), cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
}

/** Online decisions, sign-ins and spend per month for an audience the caller owns. */
export async function audienceUsage(route, request, env, auth) {
  const current = await rpc(env.REGISTRY, 'global', 'get', { name: route.params.name });
  assert(current.owner === auth.account, 'forbidden', 'You do not own this audience', 403);
  return rpc(env.ACCOUNTS, auth.account, 'audience-usage', { audience: current.name });
}

/**
 * Send a signed webhook.test event to the audience's revocation webhook now and report the
 * response, so an owner can check their endpoint. Metered at the read price.
 */
export async function audienceWebhookTest(route, request, env, auth) {
  const current = await rpc(env.REGISTRY, 'global', 'get', { name: route.params.name });
  assert(current.owner === auth.account, 'forbidden', 'You do not own this audience', 403);
  assert(current.revocation_webhook, 'no_webhook', 'Set revocation_webhook on the audience first', 409);
  await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'read', amount: price('read'), aggregate: true, detail: { audience: current.name } });
  const event = await signEvent(env, current.name, 'webhook.test');
  const result = await postEvent(env, current.revocation_webhook, event.jws);
  return { url: current.revocation_webhook, event_id: event.jti, delivered: result.ok, status: result.status, ...(result.error ? { error: result.error } : {}) };
}

/**
 * The audience's server keys (B10 N7): 1–4 public P-256 JWKs, each with a kid, that sign its
 * `DBA-RTT` echoes so devices can time the site (net.server.latency). Public, like the catalog;
 * null removes them.
 */
function cleanServerKeys(keys) {
  if (keys === null) return null;
  assert(Array.isArray(keys) && keys.length >= 1 && keys.length <= 4, 'invalid_server_keys', 'server_keys must list 1–4 public P-256 JWKs, each with a kid');
  const out = keys.map((key, i) => {
    let jwk;
    try { jwk = publicJwk(key); } catch { assert(false, 'invalid_server_keys', `server_keys[${i}] must be a public P-256 JWK`); }
    assert(typeof key.kid === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(key.kid), 'invalid_server_keys', `server_keys[${i}].kid must be 1–64 letters, digits, dots, dashes or underscores`);
    return { ...jwk, kid: key.kid };
  });
  assert(new Set(out.map(k => k.kid)).size === out.length, 'invalid_server_keys', 'server_keys must not repeat a kid');
  return out;
}

/**
 * Who may issue credentials naming this audience (todo/device_principals.md DP1): "any" account
 * for its own devices (the default, stored as no setting), "owner" only, or a list of accounts
 * besides the owner. Returns the value to store; null means "any".
 */
function cleanGrantableBy(value) {
  if (value === null || value === 'any') return null;
  if (value === 'owner') return 'owner';
  assert(Array.isArray(value) && value.length >= 1 && value.length <= GRANTOR_LIMIT && value.every(a => typeof a === 'string' && ACCOUNT_ID.test(a)) && new Set(value).size === value.length,
    'invalid_grantable_by', `grantable_by must be "any", "owner", or a list of 1–${GRANTOR_LIMIT} different account ids (the owner is always included)`);
  return [...value];
}

/**
 * Who a sign-in to this audience names (spec/device-sign-in.md): "account" (the default, stored as
 * no setting) or "device", which needs `<namespace>:sign-in` in the catalog. The gates a device
 * needs are that entry's, so the account sign-in's own demand for gates cannot be set with it.
 */
function cleanSignInSubject(value, { namespace, catalog, sign_in_gates }) {
  if (value === null || value === undefined || value === 'account') return null;
  assert(value === 'device', 'invalid_sign_in_subject', 'sign_in_subject must be "account" or "device"');
  assert(catalog?.some(e => e.action === `${namespace}:sign-in`), 'invalid_sign_in_subject', `Signing devices in needs ${namespace}:sign-in in the catalog: it is what a device's grants must allow`);
  assert(!sign_in_gates, 'invalid_sign_in_subject', `sign_in_gates is for account sign-ins: put the gates policy on ${namespace}:sign-in in the catalog instead`);
  return value;
}

/** Public audience record: the webhook URL and what it receives are the owner's business. */
function publicAudience({ revocation_webhook: _hook, account_events: _events, delegate: _delegate, ...audience }) { return audience; }

/** Register an audience whose domain the caller has proven. */
async function createAudience(body, env, auth) {
  assert(body.account_events === undefined, 'invalid_account_events', 'Register the audience first, then turn on account_events with PATCH');
  const name = String(body.name ?? '').toLowerCase();
  assert(AUDIENCE_NAME.test(name), 'invalid_audience', 'name must be a lower-case domain name you control');
  const record = newAudience(name, body, env);
  if (!domainProofUrl(env, name).startsWith('http:')) {
    const proof = await checkDomainProof(env, name, auth.account, { legacy: true });
    assert(proof.verified, 'domain_unverified', `Publish your domain proof at ${proof.url}, then retry`, 403, { reason: proof.reason, url: proof.url });
  }
  return registerAudience(record, env, auth);
}

/** The new account_events setting, once the owner may choose it and there is a webhook to send to. */
function accountEventsChange(wanted, current, changes, auth) {
  assert(typeof wanted === 'boolean', 'invalid_account_events', 'account_events must be true or false');
  // Not a staging credential's business: this tells a site about the whole account.
  if (wanted && !current.account_events) requireRecentSignIn(auth, 'send your account changes to a site', 'account_events_on');
  const webhook = changes.revocation_webhook === undefined ? current.revocation_webhook : changes.revocation_webhook;
  assert(!wanted || webhook, 'no_webhook', 'Set revocation_webhook on the audience first', 409);
  return wanted;
}

export async function audiences(route, request, env, auth) {
  if (request.method === 'GET' && route.params.name) return publicAudience(await rpc(env.REGISTRY, 'global', 'get', { name: route.params.name }));
  if (request.method === 'GET') {
    if (new URL(request.url).searchParams.get('mine') !== '1') return rpc(env.REGISTRY, 'global', 'list', {});
    // The public list route authenticates only when asked for "my audiences", so it checks the
    // scope and meters the read itself (full records, webhook URLs included).
    const caller = auth || await authenticate(request, env);
    // A device whose grant names audiences (staging, done/staged_provisioning.md SP1) sees only those.
    const all = canAccess(caller, 'audiences:read');
    assert(all || caller?.device, 'insufficient_scope', 'Credential does not allow this operation', 403);
    const listed = await rpc(env.REGISTRY, 'global', 'list', { owner: caller.account });
    const items = all ? listed.items : listed.items.filter(a => canAccess(caller, 'audiences:read', a.name));
    assert(all || items.length, 'insufficient_scope', 'Credential does not allow this operation', 403);
    const paid = paysForReads(caller) ? await rpc(env.ACCOUNTS, caller.account, 'charge', { kind: 'read', amount: price('read'), aggregate: true }) : null;
    return { ...listed, items, cost_microdollars: paid?.charged ?? 0 };
  }
  const body = await readJson(request, 65536);
  if (request.method === 'POST') {
    return createAudience(body, env, auth);
  }
  const current = await rpc(env.REGISTRY, 'global', 'get', { name: route.params.name });
  assert(current.owner === auth.account, 'forbidden', 'You do not own this audience', 403);
  const changes = audienceChanges(current, body, env);
  if (body.account_events !== undefined) changes.account_events = accountEventsChange(body.account_events, current, changes, auth);
  return updateAudience(current, changes, env, auth);
}

/** Check a new audience's values and build its record. The caller proves the domain. */
export function newAudience(name, body, env) {
  const namespace = String(body.namespace ?? '');
  const record = { name, namespace, description: String(body.description ?? '').slice(0, 300), catalog: cleanCatalog(namespace, body.catalog), redirect_uris: cleanRedirects(body.redirect_uris), accept_access_tokens: body.accept_access_tokens !== false, verified: true };
  if (body.sign_in_gates) record.sign_in_gates = cleanGatePolicy(body.sign_in_gates, 'sign_in_gates');
  if (body.server_keys) record.server_keys = cleanServerKeys(body.server_keys);
  if (body.revocation_webhook) record.revocation_webhook = cleanWebhookUrl(body.revocation_webhook, name, env);
  if (body.connector) record.connector = cleanAudienceConnector(body.connector, name, namespace, record.catalog);
  if (cleanSignInSubject(body.sign_in_subject, record)) record.sign_in_subject = 'device';
  if (body.grantable_by !== undefined) { const grantors = cleanGrantableBy(body.grantable_by); if (grantors) record.grantable_by = grantors; }
  return record;
}

/** Charge for and register a checked record whose domain is proven. */
export async function registerAudience(record, env, auth) {
  const paid = await rpc(env.ACCOUNTS, auth.account, 'charge', { id: `audience-${record.name}`, kind: 'audience', amount: price('audience'), audience_budget: grantSpendCap(auth, 'dba:audiences:write', record.name) });
  return { ...(await rpc(env.REGISTRY, 'global', 'register', { audience: record, owner: auth.account })), cost_microdollars: paid.duplicate ? 0 : paid.charged, balance_microdollars: paid.balance_microdollars };
}

/** Check the members `body` sets and return them as changes to `current`. */
export function audienceChanges(current, body, env) {
  const changes = {};
  if (body.description !== undefined) changes.description = String(body.description).slice(0, 300);
  if (body.catalog !== undefined) {
    // `service` marks the actions DBA's own service tokens use (joined balances). Only the registry
    // sets it, so a change of catalog must not lose it.
    const service = new Set((current.catalog || []).filter(e => e.service).map(e => e.action));
    changes.catalog = cleanCatalog(current.namespace, body.catalog).map(e => service.has(e.action) ? { ...e, service: true } : e);
  }
  if (body.redirect_uris !== undefined) changes.redirect_uris = cleanRedirects(body.redirect_uris);
  if (body.accept_access_tokens !== undefined) changes.accept_access_tokens = body.accept_access_tokens !== false;
  // The site's own demand for sign-in gates (done/additional_gates.md §6); null removes it.
  if (body.sign_in_gates !== undefined) changes.sign_in_gates = body.sign_in_gates === null ? null : cleanGatePolicy(body.sign_in_gates, 'sign_in_gates') ?? null;
  if (body.revocation_webhook !== undefined) changes.revocation_webhook = cleanWebhookUrl(body.revocation_webhook, current.name, env);
  if (body.server_keys !== undefined) changes.server_keys = cleanServerKeys(body.server_keys);
  // Tightening applies to credentials already issued too: renewal and online decisions refuse
  // them, as do verifiers that load this record.
  if (body.sign_in_subject !== undefined) changes.sign_in_subject = body.sign_in_subject;
  // Checked against the record as it will be, so neither half can be taken away from the other.
  const next = { ...current, ...changes };
  if (next.sign_in_subject) { const subject = cleanSignInSubject(next.sign_in_subject, next); if (body.sign_in_subject !== undefined) changes.sign_in_subject = subject; }
  if (body.grantable_by !== undefined) changes.grantable_by = cleanGrantableBy(body.grantable_by);
  // Its MCP server for connectors (audience-connectors.js), checked against the catalog it will have.
  if (body.connector !== undefined) changes.connector = cleanAudienceConnector(body.connector, current.name, current.namespace, changes.catalog ?? current.catalog);
  else if (changes.catalog && current.connector) changes.connector = cleanAudienceConnector(current.connector, current.name, current.namespace, changes.catalog);
  return changes;
}

/** Charge for and store checked changes to an audience the caller owns. */
export async function updateAudience(current, changes, env, auth) {
  clearConnectorSiteCache(env);
  const paid = await rpc(env.ACCOUNTS, auth.account, 'charge', { id: `audience-${current.name}-${Date.now()}`, kind: 'audience', amount: price('audience'), audience_budget: auth.spend_cap ?? grantSpendCap(auth, 'dba:audiences:write', current.name) });
  // Account changes need the webhook: removing it turns them off.
  if (current.account_events && changes.revocation_webhook === null) changes = { ...changes, account_events: false };
  const events = changes.account_events ?? !!current.account_events;
  const url = changes.revocation_webhook === undefined ? current.revocation_webhook : changes.revocation_webhook;
  const set = changes.account_events !== undefined || (events && url !== current.revocation_webhook)
    ? () => rpc(env.ACCOUNTS, auth.account, 'account-events-set', { audience: current.name, enabled: events, url, was: current.revocation_webhook ?? null }) : null;
  // The account learns of "on" before the record says so and of "off" after, so a failure between
  // the two never leaves a record that claims events nobody sends.
  if (events) await set?.();
  const updated = await rpc(env.REGISTRY, 'global', 'update', { name: current.name, owner: auth.account, changes });
  if (!events) await set?.();
  return { ...updated, cost_microdollars: paid.duplicate ? 0 : paid.charged, balance_microdollars: paid.balance_microdollars };
}
