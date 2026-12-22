/**
 * Shared VX4(a) event routes and bounded async delivery (task B17 VX4, B12 GH4;
 * todo/vendor_integrations.md §4 VX4).
 *
 * Routes attach to a connected VX3 operator-app installation (`ProviderDO`):
 * - Webhook receipt dedupes on the vendor delivery id, matches active routes by event type and
 *   filters (immutable repo ids, refs), trims the payload to a ≤ 2 KiB J7 site event envelope,
 *   enqueues into ProviderDO, and acknowledges within milliseconds.
 * - ProviderDO's alarm charges `provider_event` (17 µ$, D37), signs the trimmed event as
 *   `site-event+jwt` (and Standard Webhooks HMAC when a webhook secret is configured), and delivers
 *   to `webhook`, `subetha`, `cronly` or `hashbin` (a hashbin.org import sync, VX12) with bounded
 *   retries (at most 2 attempts within 10 min).
 */
import { assert, readJson } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { randomId } from '../../utils/ids.js';
import { price } from '../../utils/pricing.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { flagEnabled } from '../registry.js';
import { providerDoName } from './provider-ids.js';
import { unsealProviderSecret } from '../../services/sealing.js';
import { activeSigner, issuerName } from '../../services/issuer.js';
import { DBA_EVENT_SOURCE } from '../../services/joined-events.js';
import { JOINED_SITES } from '../../services/joined.js';
import { joinedEndpoint } from '../../services/joined-local-origins.js';
import { requireRecentSignIn } from '../../auth/reverify.js';
import { withProviderHold } from './hold.js';
import { signSiteEvent } from '../../../packages/verify/src/site-events.js';
import { signStandardWebhook } from '../../../packages/verify/src/standard-webhooks.js';
import { isPublicHost } from '../../utils/public-host.js';
import { MINUTE } from '../../utils/time.js';

const ROUTE_EVENT_ATTEMPTS = 2;
const ROUTE_EVENT_MAX_AGE_MS = 10 * MINUTE;
const ROUTE_EVENT_BATCH = 10;
const ROUTE_EVENT_RETRY_MS = MINUTE;

const GITHUB_ROUTE_EVENTS = new Set([
  '*', 'push', 'pull_request', 'pull_request_review', 'issues', 'issue_comment',
  'release', 'workflow_run', 'check_run', 'check_suite', 'deployment', 'deployment_status', 'create', 'delete'
]);

const TOPIC_RE = /^(?:@(?:me|[a-z0-9][a-z0-9_-]{0,31})\/[a-z0-9][a-z0-9._-]{0,63}|t_[0-9a-z]{26})$/i;
const JOB_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
const SYNC_ID_RE = /^syn_[a-z0-9]{16}$/;

/** A route filter's values as trimmed strings, or undefined when the route has none. */
function filterValues(filters, name, max, valid, message) {
  const values = filters?.[name];
  if (!Array.isArray(values) || !values.length) return undefined;
  assert(values.length <= max, 'invalid_route', `At most ${max} ${name} per route`);
  return values.map(value => {
    const text = String(value).trim();
    assert(valid(text), 'invalid_route', message);
    return text;
  });
}

/** Where a webhook destination may point: public HTTPS, or loopback HTTP on the local server. */
function webhookUrl(url, env) {
  assert(typeof url === 'string' && url.length <= 1000, 'invalid_route', 'destination.url is required');
  let parsed;
  try { parsed = new URL(url); } catch { assert(false, 'invalid_route', 'destination.url must be a valid URL'); }
  const allowLocal = env.ENVIRONMENT === 'local' && parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
  assert(allowLocal || (parsed.protocol === 'https:' && isPublicHost(parsed.hostname)), 'invalid_route', 'destination.url must be a public HTTPS URL');
  return parsed.toString();
}

function webhookDestination(dest, env) {
  const url = webhookUrl(dest.url, env);
  const secret = dest.secret ?? null;
  assert(secret === null || (typeof secret === 'string' && secret.startsWith('whsec_') && secret.length >= 24 && secret.length <= 256), 'invalid_route', 'destination.secret must be a whsec_ Standard Webhooks secret');
  return { destination: { kind: 'webhook', url, has_secret: secret !== null }, secret };
}

/** Destinations on the sibling sites: the field that names one, its pattern and what it must be. */
const SITE_DESTINATIONS = {
  subetha: { field: 'topic', pattern: TOPIC_RE, what: 'a valid Subetha topic' },
  cronly: { field: 'job_id', pattern: JOB_ID_RE, what: 'a valid Cronly job id' },
  hashbin: { field: 'sync_id', pattern: SYNC_ID_RE, what: 'a hashbin.org import sync id (syn_…)' }
};

/** A route's destination: { destination, secret }. */
function cleanDestination(adapter, dest, env) {
  assert(dest && typeof dest === 'object', 'invalid_route', 'destination is required');
  if (dest.kind === 'webhook') return webhookDestination(dest, env);
  if (typeof dest.kind === 'string' && Object.hasOwn(SITE_DESTINATIONS, dest.kind)) {
    const { field, pattern, what } = SITE_DESTINATIONS[dest.kind];
    assert(typeof dest[field] === 'string' && pattern.test(dest[field]), 'invalid_route', `destination.${field} must be ${what}`);
    return { destination: { kind: dest.kind, [field]: dest[field] }, secret: null };
  }
  const eventGrid = adapter.id === 'microsoft';
  assert(eventGrid && dest.kind === 'event_grid', 'invalid_route', `destination.kind must be webhook, subetha, cronly or hashbin${eventGrid ? ', or event_grid' : ''}`);
  return { destination: eventGridDestination(dest), secret: null };
}

/** Validate and normalize a VX4(a) event route definition. */
export function validateRouteInput(adapter, body, env, allowed = GITHUB_ROUTE_EVENTS) {
  const events = Array.isArray(body.events) ? [...new Set(body.events.map(e => String(e).trim()).filter(Boolean))] : [];
  assert(events.length >= 1 && events.length <= 20, 'invalid_route', 'events must list 1–20 event names');
  for (const ev of events) assert(allowed.has(ev), 'invalid_route', `Unsupported ${adapter.name} route event "${ev}"`);
  const repositories = filterValues(body.filters, 'repository_ids', 100, id => /^\d{1,20}$/.test(id), 'repository_ids must be numeric ids');
  const refs = filterValues(body.filters, 'refs', 50, ref => /^\S{1,200}$/.test(ref), 'Invalid ref pattern');
  const filters = { ...(repositories ? { repository_ids: repositories } : {}), ...(refs ? { refs } : {}) };
  return { events, filters, ...cleanDestination(adapter, body.destination, env) };
}

/**
 * A Graph route that delivers to an Event Grid partner topic in the owner's Azure (task B15 MS4;
 * todo/microsoft_integration.md §8.3). DBA only keeps the subscription alive; Graph sends every
 * notification to Event Grid, and an Event Grid subscription takes them on (subetha's `azure`
 * ingest, or the owner's own handler). The owner authorizes Microsoft Graph as a partner in that
 * resource group first.
 */
function eventGridDestination(dest) {
  const fields = {
    azure_subscription_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    resource_group: /^[A-Za-z0-9._()-]{1,90}$/,
    partner_topic: /^[A-Za-z0-9-]{3,128}$/,
    location: /^[a-z0-9]{2,40}$/
  };
  const clean = { kind: 'event_grid' };
  for (const [name, re] of Object.entries(fields)) {
    assert(typeof dest[name] === 'string' && re.test(dest[name]) && !dest[name].endsWith('.'), 'invalid_route', `destination.${name} is not valid`);
    clean[name] = dest[name];
  }
  return clean;
}

/** Graph's notification URL for an Event Grid partner topic. */
export function eventGridUrl(dest) {
  const q = new URLSearchParams({ azuresubscriptionid: dest.azure_subscription_id, resourcegroup: dest.resource_group, partnertopic: dest.partner_topic, location: dest.location });
  return `EventGrid:?${q}`;
}

/** Match a GitHub ref against a route filter pattern (exact or trailing `*`). */
export function refMatches(pattern, ref) {
  if (!ref || typeof ref !== 'string') return false;
  if (pattern.endsWith('*')) return ref.startsWith(pattern.slice(0, -1));
  return ref === pattern;
}

/** The git ref an event is about: its own, a pull request's base branch or a workflow run's branch. */
function githubRef(payload) {
  return payload.ref || (payload.pull_request?.base?.ref ? `refs/heads/${payload.pull_request.base.ref}` : undefined) || (payload.workflow_run?.head_branch ? `refs/heads/${payload.workflow_run.head_branch}` : undefined);
}

/**
 * Trim a raw GitHub webhook payload into a bounded (≤ 2 KiB) structured J7 site-event data object.
 * Never forwards unbounded vendor JSON or arbitrary bodies.
 */
export function trimGithubEvent(event, deliveryId, instId, payload) {
  const cut = (v, n = 200) => typeof v === 'string' ? v.slice(0, n) : undefined;
  const num = v => v !== undefined && v !== null ? String(v) : undefined;
  const numbered = item => item?.number ? { number: Number(item.number), title: cut(item.title, 180) } : {};
  const ref = githubRef(payload);
  const data = {
    provider: 'github',
    installation_id: String(instId),
    delivery_id: cut(deliveryId, 128),
    event: cut(event, 64),
    ...(payload.action ? { action: cut(payload.action, 64) } : {}),
    ...(payload.repository?.id ? { repository_id: num(payload.repository.id), repository: cut(payload.repository.full_name, 160) } : {}),
    ...(ref ? { ref: cut(ref, 200) } : {}),
    ...(payload.sender?.id ? { sender_id: num(payload.sender.id) } : {}),
    ...(payload.after ? { sha: cut(payload.after, 64) } : {}),
    ...numbered(payload.pull_request),
    ...numbered(payload.issue),
    ...(payload.release?.tag_name ? { tag_name: cut(payload.release.tag_name, 120) } : {}),
    ...(payload.workflow_run?.id ? { run_id: num(payload.workflow_run.id), conclusion: cut(payload.workflow_run.conclusion, 40) } : {}),
    ...(payload.check_run?.id ? { check_run_id: num(payload.check_run.id), conclusion: cut(payload.check_run.conclusion, 40) } : {}),
    ...(payload.deployment?.environment ? { environment: cut(payload.deployment.environment, 100) } : {})
  };
  return {
    data,
    repoId: payload.repository?.id ? String(payload.repository.id) : null,
    ref: ref || null
  };
}

/**
 * Where an account's routes live: its linked installations, and for Google its workspace links
 * (Gmail mailbox routes, ProviderDO `google:link:<id>`).
 */
async function routeHomes(adapter, env, account) {
  const { items } = await rpc(env.ACCOUNTS, account, 'provider-install-list', { provider: adapter.id });
  if (adapter.id !== 'google') return items;
  const { items: links } = await rpc(env.ACCOUNTS, account, 'list-links', {});
  return [...items, ...links.filter(l => l.provider === 'google' && l.kinds.includes('workspace')).map(l => ({ instance: 'link', id: l.id }))];
}

/** List all VX4(a) event routes owned by `auth.account` across linked installations. */
export async function listRoutes(adapter, env, auth) {
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} operator app is not enabled yet (flag ${adapter.flag})`, 503);
  const installs = await routeHomes(adapter, env, auth.account);
  const lists = await Promise.all(installs.map(inst =>
    rpc(env.PROVIDERS_DO, providerDoName(adapter.id, inst.instance, inst.id), 'route-list', { account: auth.account })
  ));
  return { items: lists.flatMap(l => l.items || []) };
}

/** The linked installation a new route is for: the one named, or the only one. */
export function routeInstallation(adapter, installs, installationId) {
  if (!installationId) {
    assert(installs.length === 1, 'installation_required', 'Specify installation_id', 409);
    return installs[0];
  }
  const named = installs.find(i => String(i.id) === String(installationId));
  assert(named, `${adapter.id}_not_installed`, `${adapter.name} installation ${installationId} is not linked`, 404);
  return named;
}

/** Create one VX4(a) event route (`POST /api/v1/<vendor>/routes`, charges `trust_change`). */
export async function createRoute(adapter, request, env, auth) {
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} operator app is not enabled yet (flag ${adapter.flag})`, 503);
  requireRecentSignIn(auth, `create a ${adapter.name} event route`);
  const body = await readJson(request, 16 * 1024);
  const clean = validateRouteInput(adapter, body, env);
  const fee = price('trust_change');
  return withProviderHold(env, auth.account, { provider: adapter.id, kind: 'trust_change', amount: fee }, async ({ installations: installs, charge }) => {
    assert(installs.length > 0, `${adapter.id}_not_installed`, `No ${adapter.name} installation is linked to this account`, 404);
    const chosen = routeInstallation(adapter, installs, body.installation_id);

    const id = randomId('rte', 16);
    const doId = providerDoName(adapter.id, chosen.instance, chosen.id);
    const { route } = await rpc(env.PROVIDERS_DO, doId, 'route-put', {
      id, provider: adapter.id, instance: chosen.instance, installation_id: chosen.id,
      account: auth.account, events: clean.events, filters: clean.filters,
      destination: clean.destination, secret: clean.secret
    });
    const charged = await charge(fee, { provider: adapter.id, route_id: id, installation_id: chosen.id });
    return { ...route, cost_microdollars: charged.charged };
  });
}

/**
 * Delete one VX4(a) event route (`DELETE /api/v1/<vendor>/routes/:id`). `onDeleted(install, row)`
 * lets watch routes remove their vendor subscription.
 */
export async function deleteRoute(adapter, routeParam, env, auth, onDeleted) {
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} operator app is not enabled yet (flag ${adapter.flag})`, 503);
  requireRecentSignIn(auth, `delete a ${adapter.name} event route`);
  const id = String(routeParam.params.id ?? '');
  const installs = await routeHomes(adapter, env, auth.account);
  for (const inst of installs) {
    const res = await rpc(env.PROVIDERS_DO, providerDoName(adapter.id, inst.instance, inst.id), 'route-delete', { id, account: auth.account });
    if (res.deleted) {
      if (onDeleted && res.watch) await onDeleted(inst, res.watch);
      return { deleted: true, id };
    }
  }
  assert(false, 'not_found', 'Event route not found', 404);
}

/** Where an event goes and with what headers, or null when its destination no longer takes events. */
async function deliveryTarget(env, storage, item, jws, now) {
  const dest = item.destination;
  let url;
  const headers = { 'Content-Type': 'application/jwt', 'Idempotency-Key': item.jti };

  if (dest.kind === 'webhook') {
    url = dest.url;
    if (dest.has_secret) {
      const routeRow = await storage.get(`route:${item.route_id}`);
      if (routeRow?.secret_sealed) {
        const { secret } = await unsealProviderSecret(env, {
          provider: item.provider, instance: item.instance, installationId: item.installation_id, kind: `route:${item.route_id}`
        }, routeRow.secret_sealed);
        Object.assign(headers, await signStandardWebhook({ secret, id: item.jti, timestamp: Math.floor(now / 1000), body: jws }));
      }
    }
  } else if (dest.kind === 'subetha') {
    let grant;
    try {
      grant = await rpc(env.ACCOUNTS, item.account, 'joined-events-token', { source: DBA_EVENT_SOURCE });
    } catch (err) {
      if (['events_paused', 'source_not_allowed', 'not_found'].includes(err.code)) return null;
      throw err;
    }
    const site = JOINED_SITES.find(s => s.name === 'subetha.us');
    url = joinedEndpoint(env, site, `https://subetha.us/${dest.topic}`);
    headers.Authorization = `Bearer ${grant.token}`;
  } else if (dest.kind === 'cronly') {
    const site = JOINED_SITES.find(s => s.name === 'cronly.org');
    url = joinedEndpoint(env, site, `https://cronly.org/api/v1/jobs/${encodeURIComponent(dest.job_id)}/trigger`);
  } else if (dest.kind === 'hashbin') {
    // hashbin.org re-imports the sync's file and repoints its alias; it checks the event's
    // signature and that `acct` is the DBA account the sync was set up with.
    const site = JOINED_SITES.find(s => s.name === 'hashbin.org');
    url = joinedEndpoint(env, site, `https://hashbin.org/api/imports/sync/${dest.sync_id}`);
  } else {
    return null;
  }
  return { url, headers };
}

async function attemptRouteDelivery(env, storage, item, now) {
  if (!flagEnabled(env, 'd37_prices')) return 'done';
  // Charge provider_event (provider_watch_event for watch routes) once per delivery (first attempt
  // only; retries reuse the same paid event).
  if (!item.charged) {
    const kind = item.charge_kind === 'provider_watch_event' ? 'provider_watch_event' : 'provider_event';
    try {
      await rpc(env.ACCOUNTS, item.account, 'provider-charge', {
        id: `pevt-${item.jti}`, kind, amount: price(kind),
        detail: { provider: item.provider, route_id: item.route_id, event: item.vendor_event }
      });
    } catch (err) {
      if (err.status === 402) return 'done'; // insufficient balance drops without retrying forever
      throw err;
    }
    item.charged = true;
  }

  const jws = await signSiteEvent({
    iss: issuerName(env), acct: item.account, jti: item.jti,
    iat: Math.floor(now / 1000), type: item.event_type, data: item.data
  }, await activeSigner(env));

  const dest = item.destination;
  const fetcher = dest.kind === 'webhook' ? vendorFetch(env) : (env.JOINED_FETCH || vendorFetch(env));
  const target = await deliveryTarget(env, storage, item, jws, now);
  if (!target) return 'done';
  const res = await fetcher(target.url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000), headers: target.headers, body: jws });
  await res.body?.cancel();
  return res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429) ? 'done' : 'retry';
}

/** Drain due `evq:` route-delivery entries inside `ProviderDO.alarm()`. Returns next wake time or null. */
export async function deliverRouteOutbox(env, storage, now) {
  let next = null;
  let handled = 0;
  for (const [key, item] of await storage.list({ prefix: 'evq:', limit: 50 })) {
    if (item.next_at > now && now - item.created_at < ROUTE_EVENT_MAX_AGE_MS) {
      next = Math.min(next ?? Infinity, item.next_at);
      continue;
    }
    if (handled++ >= ROUTE_EVENT_BATCH) {
      next = Math.min(next ?? Infinity, now + 1000);
      continue;
    }
    if (now - item.created_at >= ROUTE_EVENT_MAX_AGE_MS) {
      await storage.delete(key);
      continue;
    }
    let outcome;
    try { outcome = await attemptRouteDelivery(env, storage, item, now); } catch { outcome = 'retry'; }
    if (outcome === 'done' || item.attempts + 1 >= ROUTE_EVENT_ATTEMPTS) {
      await storage.delete(key);
      continue;
    }
    const retry = { ...item, attempts: item.attempts + 1, next_at: now + ROUTE_EVENT_RETRY_MS };
    await storage.put(key, retry);
    next = Math.min(next ?? Infinity, retry.next_at);
  }
  return next;
}
