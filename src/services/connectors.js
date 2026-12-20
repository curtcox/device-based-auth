/**
 * Connector records (task B17 VX6, todo/vendor_integrations.md §4 VX6, todo/anthropic_integration.md
 * §5.2). An MCP client the owner connects (Claude, ChatGPT, Claude Code, …) gets one record per
 * client in the owner's account: grants per site, one status-list bit and one Revoke. Each consent
 * for another site's MCP URL extends the same record. Sites verify the record's tokens offline
 * with @devicebasedauth/verify (`acceptConnectorTokens: true`); the token has no device key, so it
 * is a bearer token with compensations: one audience, an hour, revocation through the status list,
 * rotating refresh tokens with reuse detection.
 *
 * The record is a credential record of kind "service", purpose "connector" (like the joined view,
 * spec/credential.md §6b), so revoking it uses the ordinary status-list and webhook path.
 */
import { assert } from '../utils/errors.js';
import { randomId } from '../utils/ids.js';
import { FIRST_PARTY, firstPartySiblings } from './first-party.js';
import { siteDiscovery } from './site-discovery.js';
import { activeSigner, issuerName } from './issuer.js';
import { signConnectorToken } from '../../packages/verify/src/issuer.js';
import { flagEnabled } from '../providers/registry.js';
import { knownClientByCimd } from '../auth/known-clients.js';
import { DAY_SECONDS, HOUR_SECONDS } from '../utils/time.js';

/** Connector access tokens last an hour (AN §5.2). */
export const CONNECTOR_TOKEN_SECONDS = HOUR_SECONDS;
/**
 * A refresh the account's balance couldn't pay for gets a token this short, marked `unpaid: true`,
 * so a paid one follows soon after a top-up (spec/credential.md §6d).
 */
export const UNPAID_TOKEN_SECONDS = 120;
// The sites whose MCP server refuses every call on an unpaid token with a 402 and a deposit link.
// Any other site would serve it, so its refreshes still fail on an empty balance.
const UNPAID_REFRESH = new Set(['subetha']);
/** May this site's connector be refreshed without payment? (The gateway's own slot may not.) */
export function unpaidRefreshOk(siteName) {
  return UNPAID_REFRESH.has(FIRST_PARTY.find(s => s.name === siteName)?.namespace);
}
/** A record lasts a year from its latest consent; after that the client connects again. */
export const CONNECTOR_LIFETIME = 365 * DAY_SECONDS;
/** At most this many live connector records per account. */
export const MAX_CONNECTORS = 25;

// subetha answers MCP on its own host and on mcp.subetha.us (subetha workers/api/src/mcp.ts).
const EXTRA_RESOURCES = { 'subetha.us': ['https://mcp.subetha.us/mcp'] };

/**
 * Every built-in site an MCP client could connect to through DBA, with the MCP URLs that name it
 * (for build scripts and lookups by name); what this instance offers is connectorSites(env).
 */
export const CONNECTOR_SITES = Object.freeze(FIRST_PARTY.filter(s => s.namespace !== 'dba').map(site => ({
  site, resources: [siteDiscovery(site).mcp_url, ...(EXTRA_RESOURCES[site.name] || [])]
})));

/** The connector sites of this instance: its configured first-party siblings (FIRST_PARTY_SITES). */
export function connectorSites(env) {
  const names = new Set(firstPartySiblings(env).map(s => s.name));
  return CONNECTOR_SITES.filter(s => names.has(s.site.name));
}

/** The configured first-party site whose MCP URL this is, or null. */
export function connectorSite(resource, env) {
  return connectorSites(env).find(s => s.resources.includes(resource))?.site ?? null;
}

// Beyond the service reads, the read each site's MCP tools need to be useful: cronly's jobs and
// runs, subetha's messages (its tools publish or poll; account:read alone serves none of them).
const DEFAULT_READS = { cronly: ['cronly:read'], subetha: ['subetha:subscribe'] };

/** Read-only actions a client gets when it asks for none: the site's service reads and its plain read. */
export function defaultConnectorActions(site) {
  // A registered audience's connector names its own (audience-connectors.js).
  if (site.third_party) return [...site.default_actions];
  return [...site.catalog.filter(e => e.service === true).map(e => e.action), ...(DEFAULT_READS[site.namespace] || [])];
}

/**
 * The site actions an authorization asks for. Scope values may be full actions
 * ("hashbin:content:write") or the site's own names ("content:write"); `openid` and
 * `offline_access` are ignored, and none means the read-only default. Sign-in is never granted.
 */
export function connectorActions(site, scope) {
  const asked = String(scope ?? '').split(' ').filter(s => s && s !== 'openid' && s !== 'offline_access');
  if (!asked.length) return defaultConnectorActions(site);
  const full = asked.map(s => s.startsWith(`${site.namespace}:`) ? s : `${site.namespace}:${s}`);
  const allowed = new Set(site.catalog.map(e => e.action).filter(a => a !== `${site.namespace}:session`));
  assert(full.every(a => allowed.has(a)), 'invalid_scope', `scope may only list ${site.name} actions: ${[...allowed].map(a => a.slice(site.namespace.length + 1)).join(', ')}`);
  return [...new Set(full)];
}

/**
 * The other sites an owner allowed on one consent screen (`also`: site names), each with its
 * read-only default actions: [{ site, actions }].
 */
export function connectorAlso(site, also, env) {
  if (also === undefined || also === null) return [];
  const offered = connectorSites(env);
  assert(Array.isArray(also) && also.length <= offered.length && also.every(n => typeof n === 'string'), 'invalid_request', 'also must be a list of site names');
  return [...new Set(also)].filter(n => n !== site.name).map(name => {
    const other = offered.find(s => s.site.name === name)?.site;
    assert(other, 'invalid_request', `also may only name ${offered.map(s => s.site.name).join(', ')}`);
    return { site: other.name, actions: defaultConnectorActions(other) };
  });
}

/**
 * The monthly spending limits an owner set on the consent screen (`budgets`: site name → dollars,
 * or null for no limit), for the sites this consent covers. A site left out keeps the limit it
 * has; one that is not part of the consent is refused, so a limit is never dropped unseen.
 */
export function connectorBudgets(budgets, sites) {
  if (budgets === undefined || budgets === null) return {};
  assert(typeof budgets === 'object' && !Array.isArray(budgets), 'invalid_request', 'budgets must be an object of site names');
  for (const [name, usd] of Object.entries(budgets)) {
    assert(sites.includes(name), 'invalid_request', `budgets may only name ${sites.join(', ')}`);
    assert(usd === null || (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 && usd <= 1e6), 'invalid_request', 'A monthly limit must be a number of dollars from 0 to 1,000,000, or null for none');
  }
  return { ...budgets };
}

/**
 * The gateway's consent (/mcp/all, VX8): actions on any of the sites, full names
 * ("hashbin:content:write"); none means every site's read-only default. [{ site, actions }],
 * one entry per site named.
 */
export function gatewayActions(scope, env) {
  const offered = connectorSites(env);
  const asked = String(scope ?? '').split(' ').filter(s => s && s !== 'openid' && s !== 'offline_access');
  if (!asked.length) return offered.map(({ site }) => ({ site: site.name, actions: defaultConnectorActions(site) }));
  const ofSite = site => asked.filter(a => a.startsWith(`${site.namespace}:`));
  assert(asked.every(a => offered.some(({ site }) => a.startsWith(`${site.namespace}:`))), 'invalid_scope', `gateway scopes are site actions such as hashbin:content:write (sites: ${offered.map(s => s.site.name).join(', ')})`);
  return offered.filter(({ site }) => ofSite(site).length).map(({ site }) => ({ site: site.name, actions: connectorActions(site, ofSite(site).join(' ')) }));
}

/** What the consent page shows for the gateway: every site's actions, by full name. */
export function describeGateway(env) {
  const actions = {}; const defaults = [];
  for (const { site } of connectorSites(env)) {
    for (const e of site.catalog) if (e.action !== `${site.namespace}:session`) actions[e.action] = `${site.name}: ${e.description}`;
    defaults.push(...defaultConnectorActions(site));
  }
  return { site: connectorSites(env).map(s => s.site.name).join(', '), gateway: true, sites: connectorSites(env).map(({ site }) => ({ site: site.name, namespace: site.namespace })), description: 'One connector for every site, through devicebasedauth.org\'s gateway.', actions, default_actions: defaults, others: [] };
}

/** What the consent page shows for a site resource. */
export function describeConnectorSite(site, env) {
  return {
    site: site.name, namespace: site.namespace, description: site.description, ...(site.third_party ? { third_party: true } : {}),
    actions: Object.fromEntries(site.catalog.filter(e => e.action !== `${site.namespace}:session`).map(e => [e.action.slice(site.namespace.length + 1), e.description])),
    default_actions: defaultConnectorActions(site).map(a => a.slice(site.namespace.length + 1)),
    // The other sites the same screen can connect at once, with what they would get.
    others: connectorSites(env).filter(s => s.site !== site).map(({ site: other }) => ({
      site: other.name, description: other.description,
      default_actions: Object.fromEntries(defaultConnectorActions(other).map(a => [a.slice(other.namespace.length + 1), other.catalog.find(e => e.action === a)?.description ?? a]))
    }))
  };
}

/**
 * A site's action namespace in a record: a first-party site's, else the one the record noted when
 * a registered audience was connected (`sites`, account/connectors.js).
 */
export function siteNamespace(record, siteName) {
  return FIRST_PARTY.find(s => s.name === siteName)?.namespace ?? record?.sites?.[siteName];
}

/** The record's actions on one site, space-separated (the token response's `scope`). */
export function connectorScope(record, siteName) {
  const ns = siteNamespace(record, siteName);
  return record.grants.flatMap(g => g.actions).filter(a => a.startsWith(`${ns}:`)).join(' ');
}

/**
 * The mTLS issuing CA to bind into connector/gateway tokens (`cnf.ca`, VX6/OA1 §6.3), or null.
 * Active only when `chatgpt_mtls` is enabled, `CHATGPT_MTLS_CA` is configured, and the client's
 * known-client entry declares `binding: "client-certificate"`.
 */
export function connectorMtlsCa(env, clientId) {
  if (!flagEnabled(env, 'chatgpt_mtls')) return null;
  const ca = typeof env?.CHATGPT_MTLS_CA === 'string' ? env.CHATGPT_MTLS_CA.trim() : '';
  if (!ca) return null;
  return knownClientByCimd(clientId)?.binding === 'client-certificate' ? ca : null;
}

/**
 * Sign an hour's token (or `lifetime` seconds') for one site from a live record. The token carries only that site's
 * grant, the record's status entry and the client that holds it.
 */
export async function connectorToken(env, account, record, siteName, now = Date.now(), lifetime = CONNECTOR_TOKEN_SECONDS, { bindCa = true, unpaid = false } = {}) {
  assert(record.kind === 'service' && record.purpose === 'connector' && !record.revoked_at && record.exp * 1000 > now && record.aud.includes(siteName), 'invalid_grant', 'This connection was revoked or has expired', 400);
  const ns = siteNamespace(record, siteName);
  const grants = ns ? record.grants.filter(g => g.actions.every(a => a.startsWith(`${ns}:`))) : [];
  assert(grants.length, 'invalid_grant', 'This connection has no grant for that site', 400);
  const iat = Math.floor(now / 1000);
  const ca = bindCa ? connectorMtlsCa(env, record.client_id) : null;
  return signConnectorToken({
    iss: issuerName(env), sub: record.device_id, acct: account, aud: [siteName], cid: record.cid, jti: randomId('ctk'),
    iat, nbf: iat, exp: Math.min(record.exp, iat + lifetime), ver: 1,
    svc: 'connector', client_id: record.client_id, ...(ca ? { cnf: { ca } } : {}), device: { name: record.device.name, kind: 'connector' }, grants,
    status: { status_list: { uri: record.status.uri, idx: record.status.idx } }, ...(unpaid ? { unpaid: true } : {})
  }, await activeSigner(env));
}
