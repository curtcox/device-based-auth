// Shared site events through subetha (task B11 J7, spec/site-events.md): the account's explicit
// consent and the short-lived single-topic publish tokens DBA mints from it for one source site.
import { assert, ApiError } from '../utils/errors.js';
import { JOINED_SITES } from './joined.js';
import { activeSigner, issuerName } from './issuer.js';
import { signAccessToken } from '../../packages/verify/src/issuer.js';
import { randomId } from '../utils/ids.js';
import { joinedEndpoint } from './joined-local-origins.js';
import { verifySiteEvent, SITE_EVENT_MAX_LENGTH, SITE_EVENT_TYPES } from '../../packages/verify/src/site-events.js';
import { decodeJws } from '../../packages/verify/src/jose.js';
import { MINUTE, DAY_SECONDS } from '../utils/time.js';
import { flagEnabled } from '../providers/registry.js';

export const EVENTS_LIFETIME = 30 * DAY_SECONDS;
const EVENT_TOKEN_SECONDS = 300;
export const EVENTS_AUDIENCE = 'subetha.us';
export const DBA_EVENT_SOURCE = 'devicebasedauth.org';
const MAX_BUDGET = 100_000_000;

/**
 * The event types each first-party site may produce (spec/site-events.md). transfer.completed
 * stays reserved (tally moves money between sites, D19); credential.revoked keeps DBA's own webhook protocol.
 */
export const EVENT_SOURCES = Object.freeze({
  [DBA_EVENT_SOURCE]: Object.freeze(SITE_EVENT_TYPES.filter(type => type.endsWith('.link_failed') || type.endsWith('.link_limited') || type.endsWith('.event'))),
  'hashbin.org': Object.freeze(['balance.low', 'balance.deposited', 'account.frozen', 'account.link_removed', 'content.published', 'content.expiring', 'alias.expiring']),
  'cronly.org': Object.freeze(['balance.low', 'balance.deposited', 'account.frozen', 'account.link_removed', 'run.finished', 'run.failed']),
  'subetha.us': Object.freeze(['balance.low', 'balance.deposited', 'account.frozen', 'account.link_removed', 'endpoint.failed'])
});

/** What a vendor's own events need turned on here: the operator app (or, for Google, the Chat app) that receives them. */
const VENDOR_EVENT_FLAGS = Object.freeze({ 'github.event': ['github_app'], 'microsoft.event': ['microsoft_operator_app'], 'google.event': ['google_operator_client', 'google_chat_app'] });

/** The event types to choose from: those this server can send, and those already `chosen`, so that they can be taken back. */
export function availableEvents(env, chosen = {}) {
  const sent = type => !VENDOR_EVENT_FLAGS[type] || VENDOR_EVENT_FLAGS[type].some(flag => flagEnabled(env, flag));
  return Object.fromEntries(Object.entries(EVENT_SOURCES).map(([site, types]) => [site, types.filter(type => sent(type) || chosen[site]?.includes(type))]));
}

// One exact subetha topic (its spec §1.2); "@me/" is resolved by subetha to the linked handle.
const TOPIC = /^(?:@(?:me|[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/[A-Za-z0-9_-]{1,64}|t_[a-z2-7]{26})$/;
export const ACCOUNT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * Validate a consent request into its canonical record fields. Only known first-party sources and
 * their own types; at least one; one exact topic; a whole-µ$ monthly budget for publishing.
 * @param {{topic: string, sources: Record<string, string[]>, budget_microdollars_per_month: number}} body
 */
export function eventConsent(body) {
  const { topic, sources, budget_microdollars_per_month: budget } = body || {};
  assert(typeof topic === 'string' && TOPIC.test(topic), 'invalid_topic', 'topic must be one exact subetha topic, such as @me/events');
  assert(sources && typeof sources === 'object' && !Array.isArray(sources), 'invalid_sources', 'sources must map sites to event types');
  const names = Object.keys(sources);
  assert(names.length >= 1 && names.length <= Object.keys(EVENT_SOURCES).length, 'invalid_sources', 'Choose 1–4 source sites');
  const canonical = {};
  for (const site of Object.keys(EVENT_SOURCES)) {
    if (!Object.hasOwn(sources, site)) continue;
    const types = sources[site];
    assert(Array.isArray(types) && types.length >= 1 && types.length <= EVENT_SOURCES[site].length && new Set(types).size === types.length && types.every(t => EVENT_SOURCES[site].includes(t)), 'invalid_sources', `${site} can send only ${EVENT_SOURCES[site].join(', ')}`);
    canonical[site] = EVENT_SOURCES[site].filter(t => types.includes(t));
  }
  assert(Object.keys(canonical).length === names.length, 'invalid_sources', 'Only devicebasedauth.org, hashbin.org, cronly.org and subetha.us send events');
  assert(Number.isSafeInteger(budget) && budget >= 10_000 && budget <= MAX_BUDGET && budget % 10_000 === 0, 'invalid_budget', 'budget_microdollars_per_month must be whole cents from $0.01 to $100');
  return { topic, sources: canonical, budget };
}

/** The record's only grant: publish on that topic, within the monthly budget subetha enforces. */
export function eventGrants({ topic, budget }) {
  return [{ actions: ['subetha:publish'], resources: [topic], limits: { spend_usd_per_month: budget / 1_000_000 } }];
}

/**
 * Mint a 5-minute publish token for one source site. The caller checked the source's identity; this
 * re-checks the live record so a revoked, expired or changed consent never yields a token.
 */
export async function eventToken(env, account, record, source, now = Date.now()) {
  assert(record?.kind === 'service' && record.purpose === 'events' && !record.revoked_at && record.exp * 1000 > now, 'events_paused', 'Site events are not enabled for this account', 409);
  const types = record.sources?.[source];
  assert(Array.isArray(types) && types.length, 'source_not_allowed', `${source} may not send events to this account`, 403);
  assert(JSON.stringify(record.grants) === JSON.stringify(eventGrants(record)), 'invalid_service_grants', 'Event grants must publish to one topic', 403);
  const iat = Math.floor(now / 1000);
  const exp = Math.min(record.exp, iat + EVENT_TOKEN_SECONDS);
  const token = await signAccessToken({ iss: issuerName(env), sub: record.device_id, acct: account, aud: [EVENTS_AUDIENCE], cid: record.cid, jti: randomId('svc'), iat, nbf: iat, exp, ver: 1,
    svc: 'events', device: { name: `${source} events`, kind: 'service' }, grants: record.grants,
    status: { status_list: { uri: record.status.uri, idx: record.status.idx } } }, await activeSigner(env));
  return { token, topic: record.topic, types, expires_at: exp };
}

/** Source sites are first-party audiences other than DBA itself. */
export function eventSource(name) {
  const site = JOINED_SITES.find(s => s.name === name);
  assert(site && EVENT_SOURCES[name], 'invalid_source', 'source must be hashbin.org, cronly.org or subetha.us');
  return site;
}

/**
 * Account events that make DBA's cached summary of the emitting site out of date. Only these may be
 * sent as receipts.
 */
const INVALIDATING_TYPES = Object.freeze(['balance.low', 'balance.deposited', 'account.frozen', 'account.link_removed']);
const JWKS_TTL_MS = 5 * MINUTE;
const JWKS_REFETCH_MS = MINUTE;
const jwksCache = new Map();

/** The issuers a site may sign as: its production origin, and its loopback origin in local mode. */
function siteIssuers(env, site) {
  return new Set([`https://${site.name}`, new URL(joinedEndpoint(env, site, `https://${site.name}/`)).origin]);
}

/** Fetch a site's public event keys from its fixed well-known URL (never a header URL); bounded and cached. */
async function siteJwks(env, site, now, { refresh = false } = {}) {
  const cached = jwksCache.get(site.name);
  if (cached && now - cached.at < JWKS_TTL_MS && (!refresh || now - cached.at < JWKS_REFETCH_MS)) return cached.jwks;
  const url = joinedEndpoint(env, site, `https://${site.name}/.well-known/jwks.json`);
  try {
    const response = await (env.JOINED_FETCH || fetch)(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
    const text = response.ok ? await response.text() : '';
    if (!response.ok) await response.body?.cancel?.();
    assert(response.ok && text.length <= 16384, 'events_keys_unavailable', `${site.name} event keys are unavailable`, 503);
    const jwks = JSON.parse(text);
    assert(Array.isArray(jwks?.keys) && jwks.keys.length <= 16, 'events_keys_unavailable', `${site.name} event keys are invalid`, 503);
    jwksCache.set(site.name, { at: now, jwks });
    return jwks;
  } catch (error) {
    if (error.code === 'events_keys_unavailable') throw error;
    assert(false, 'events_keys_unavailable', `${site.name} event keys are unavailable`, 503);
  }
}

const claimedSource = (env, claims) => JOINED_SITES.find(site => EVENT_SOURCES[site.name] && siteIssuers(env, site).has(claims?.iss));

/** The source site an event says it is from, before its signature is checked; undefined when it names none. */
export const receiptSource = (env, jws) => claimedSource(env, decodeJws(jws, SITE_EVENT_MAX_LENGTH).payload);

/**
 * Verify an account event a source site already published, for cache invalidation. The caller is
 * the source's audience owner; the signature additionally proves the site's own event signer made it,
 * for the account and site named, recently. Returns the claims the account object needs.
 * @param {object} env
 * @param {string} jws compact site-event JWS
 * @param {number} now milliseconds
 */
export async function verifyReceipt(env, jws, now = Date.now()) {
  assert(typeof jws === 'string' && jws.length <= SITE_EVENT_MAX_LENGTH, 'invalid_event', 'event must be one compact site-event JWS', 400);
  let claimed;
  try { claimed = decodeJws(jws, SITE_EVENT_MAX_LENGTH).payload; } catch { assert(false, 'invalid_event', 'event is not a compact JWS', 400); }
  const site = claimedSource(env, claimed);
  assert(site, 'invalid_event', 'event is not from hashbin.org, cronly.org or subetha.us', 400);
  assert(ACCOUNT_ID.test(claimed.acct || ''), 'invalid_event', 'event names no DBA account', 400);
  const options = { issuer: claimed.iss, account: claimed.acct, now: Math.floor(now / 1000) };
  let verified;
  try { verified = await verifySiteEvent(jws, { ...options, jwks: await siteJwks(env, site, now) }); } catch (error) {
    if (error.code !== 'unknown_kid') throw verificationRefusal(error);
    // A rotated key: refetch at most once a minute, then fail closed.
    try { verified = await verifySiteEvent(jws, { ...options, jwks: await siteJwks(env, site, now, { refresh: true }) }); } catch (again) { throw verificationRefusal(again); }
  }
  const { type, jti, iat, acct } = verified.payload;
  assert(INVALIDATING_TYPES.includes(type), 'not_an_account_event', `Only ${INVALIDATING_TYPES.join(', ')} are receipts`, 422);
  return { site, account: acct, type, jti, iat };
}

function verificationRefusal(error) {
  if (error.code === 'events_keys_unavailable') return error;
  return new ApiError(400, 'invalid_event', `Site event refused: ${error.message}`, { reason: error.code || 'invalid_event' });
}
