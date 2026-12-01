// Shared site events through subetha (STATUS B11 J7, spec/site-events.md): the account's explicit
// consent and the short-lived single-topic publish tokens DBA mints from it for one source site.
import { assert } from '../utils/errors.js';
import { JOINED_SITES } from './joined.js';
import { activeSigner, issuerName } from './issuer.js';
import { signAccessToken } from '../../packages/verify/src/issuer.js';
import { randomId } from '../utils/ids.js';

export const EVENTS_LIFETIME = 30 * 86400;
export const EVENT_TOKEN_SECONDS = 300;
export const EVENTS_AUDIENCE = 'subetha.us';
const MAX_BUDGET = 100_000_000;

/**
 * The event types each first-party site may produce (spec/site-events.md). transfer.completed
 * stays reserved until D19; credential.revoked keeps DBA's own webhook protocol.
 */
export const EVENT_SOURCES = Object.freeze({
  'hashbin.org': Object.freeze(['balance.low', 'balance.deposited', 'account.frozen', 'account.link_removed', 'content.published', 'content.expiring', 'alias.expiring']),
  'cronly.org': Object.freeze(['balance.low', 'balance.deposited', 'account.frozen', 'account.link_removed', 'run.finished', 'run.failed']),
  'subetha.us': Object.freeze(['balance.low', 'balance.deposited', 'account.frozen', 'account.link_removed', 'endpoint.failed'])
});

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
  assert(names.length >= 1 && names.length <= 3, 'invalid_sources', 'Choose 1–3 source sites');
  const canonical = {};
  for (const site of Object.keys(EVENT_SOURCES)) {
    if (!Object.hasOwn(sources, site)) continue;
    const types = sources[site];
    assert(Array.isArray(types) && types.length >= 1 && types.length <= EVENT_SOURCES[site].length && new Set(types).size === types.length && types.every(t => EVENT_SOURCES[site].includes(t)), 'invalid_sources', `${site} can send only ${EVENT_SOURCES[site].join(', ')}`);
    canonical[site] = EVENT_SOURCES[site].filter(t => types.includes(t));
  }
  assert(Object.keys(canonical).length === names.length, 'invalid_sources', 'Only hashbin.org, cronly.org and subetha.us send events');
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
