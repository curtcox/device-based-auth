/**
 * Google Workspace Events API subscriptions for VX4(a) event routes (task B16 GO4, B17 VX4;
 * todo/google_integration.md §8.1): Chat spaces (`space:<id>`) and Meet spaces (`meet:<id>`),
 * publishing CloudEvents to the operator topic (GOOGLE_PUBSUB_TOPIC, which must be in the same
 * Cloud project as the operator OAuth client) and pushed back through `pubsub-push.js`. Behind the
 * flag `google_pubsub_sources`. Drive is left to its push channels (its Events API is a preview).
 *
 * - Subscriptions carry no resource data (`includeResource: false`), so they live up to 7 days and
 *   an event names only what changed (a message, a transcript); consumers read more with their own
 *   grant. Nothing is read at delivery.
 * - Google chooses the subscription id, so a push cannot name its installation the way a Forms
 *   watch id does: each subscription has an index row in its own ProviderDO
 *   (`google:subscriptions:<id>` → installation), written when it is made and deleted with it.
 * - The alarm renews at two-thirds of the lifetime (PATCH `ttl` 0 = the longest Google allows).
 *   Lifecycle events: `expirationReminder` renews now; `suspended` and `expired` make a new one,
 *   as does a renewal that finds the subscription suspended.
 */
import { assert } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { providerDoName } from '../../durable-objects/provider-do.js';
import { googleCall } from './watch-google.js';
import { pubsubTopic } from './watch-google-forms.js';
import { DAY } from '../../utils/time.js';

const API = 'https://workspaceevents.googleapis.com/v1';
const ID = '[A-Za-z0-9_-]{1,200}';
export const SUBSCRIPTION_RE = /^\/\/workspaceevents\.googleapis\.com\/subscriptions\/([A-Za-z0-9_-]{1,200})$/;
const LIFECYCLE = {
  'google.workspace.events.subscription.v1.expirationReminder': 'reauthorizationRequired',
  'google.workspace.events.subscription.v1.suspended': 'subscriptionRemoved',
  'google.workspace.events.subscription.v1.expired': 'subscriptionRemoved'
};

// Route event name → Google event type, per source kind.
const KINDS = {
  chat: {
    re: new RegExp(`^space:(${ID})$`), action: 'google:chat:read', target: id => `//chat.googleapis.com/spaces/${id}`,
    events: { 'chat.message.created': 'google.workspace.chat.message.v1.created', 'chat.message.updated': 'google.workspace.chat.message.v1.updated', 'chat.message.deleted': 'google.workspace.chat.message.v1.deleted' }
  },
  meet: {
    re: new RegExp(`^meet:(${ID})$`), action: 'google:meet:read', target: id => `//meet.googleapis.com/spaces/${id}`,
    events: {
      'meet.conference.started': 'google.workspace.meet.conference.v2.started', 'meet.conference.ended': 'google.workspace.meet.conference.v2.ended',
      'meet.recording.fileGenerated': 'google.workspace.meet.recording.v2.fileGenerated', 'meet.transcript.fileGenerated': 'google.workspace.meet.transcript.v2.fileGenerated'
    }
  }
};
export const EVENTS_API_EVENTS = Object.freeze(Object.values(KINDS).flatMap(k => Object.keys(k.events)));
const ROUTE_EVENT = Object.fromEntries(Object.values(KINDS).flatMap(k => Object.entries(k.events).map(([name, type]) => [type, name])));

const cut = (v, len = 200) => typeof v === 'string' ? v.slice(0, len) : undefined;
const indexName = id => providerDoName('google', 'subscriptions', id);

/** The source a route names, or null when it is not a Workspace Events source. */
export function parseEventsSource(resource) {
  for (const [kind, k] of Object.entries(KINDS)) {
    const m = k.re.exec(resource);
    if (m) return { resource, kind, id: m[1], action: k.action, resources: [resource], lifetime_ms: 7 * DAY };
  }
  return null;
}
export const isEventsSource = source => Object.hasOwn(KINDS, source?.kind);

/** The Google event types for a route's events on this source; `*` means all of them. */
function eventTypes(source, events) {
  const table = KINDS[source.kind].events;
  const names = events.includes('*') ? Object.keys(table) : events.filter(e => Object.hasOwn(table, e));
  assert(names.length, 'invalid_route', `A ${source.kind} route needs one of: ${Object.keys(table).join(', ')}`);
  return names.map(n => table[n]);
}

/** A finished long-running operation's Subscription (Google answers create and patch with one). */
async function finished(env, token, op) {
  let o = op;
  if (!o?.done && typeof o?.name === 'string' && /^operations\/[A-Za-z0-9_.-]{1,300}$/.test(o.name)) o = await googleCall(env, token, `${API}/${o.name}`);
  assert(o?.done && !o.error, 'google_502', String(o?.error?.message || 'Google did not finish the subscription').slice(0, 300), 502);
  return o.response ?? {};
}

const opened = (sub, id, now) => ({ id, pubsub: true, expires_at: Date.parse(sub.expireTime) || now + 7 * DAY, rotated: false });

export default {
  async create(env, token, { source, events, installId, now }) {
    const pubsubTopicName = pubsubTopic(env);
    const sub = await finished(env, token, await googleCall(env, token, `${API}/subscriptions`, {
      targetResource: KINDS[source.kind].target(source.id), eventTypes: eventTypes(source, events),
      notificationEndpoint: { pubsubTopic: pubsubTopicName }, payloadOptions: { includeResource: false }
    }));
    const id = /^subscriptions\/([A-Za-z0-9_-]{1,200})$/.exec(String(sub.name || ''))?.[1];
    assert(id, 'google_502', 'Google returned no subscription name', 502);
    try {
      await rpc(env.PROVIDERS_DO, indexName(id), 'subscription-index', { install: String(installId) });
    } catch (err) {
      await googleCall(env, token, `${API}/subscriptions/${id}`, undefined, 'DELETE').catch(() => {});
      throw err;
    }
    return opened(sub, id, now);
  },

  /**
   * Extend to the longest lifetime. A subscription Google suspended (its lifecycle event may never
   * arrive when the topic refuses Google's publishing) is replaced by a new one.
   */
  async renew(env, token, watch, args) {
    const sub = await finished(env, token, await googleCall(env, token, `${API}/subscriptions/${watch.id}?updateMask=ttl`, { ttl: '0s' }, 'PATCH'));
    if (sub.state && sub.state !== 'ACTIVE') {
      await this.remove(env, token, watch);
      return this.create(env, token, { ...args, source: watch.source });
    }
    return opened(sub, watch.id, args.now);
  },

  async remove(env, token, watch) {
    try { await googleCall(env, token, `${API}/subscriptions/${watch.id}`, undefined, 'DELETE'); }
    catch (err) { if (err.code !== 'google_watch_gone') throw err; }
    await rpc(env.PROVIDERS_DO, indexName(watch.id), 'subscription-index', { install: null }).catch(() => {});
  }
};

/** The installation a subscription belongs to (from its index row), or null. */
export async function subscriptionInstall(env, id) {
  return (await rpc(env.PROVIDERS_DO, indexName(id), 'subscription-index', {})).install ?? null;
}

/**
 * One CloudEvent pushed by Pub/Sub → a watch item, or null for what routes never take. The data
 * names the changed resource only (`{ message: { name } }`, `{ transcript: { name } }`, …).
 */
export function eventsItem(message, subscriptionId) {
  const a = message.attributes;
  const type = cut(a['ce-type'], 120) || '';
  const base = { watch_id: subscriptionId, pubsub: true, delivery_id: `wse-${cut(a['ce-id'], 280) || cut(message.messageId, 100)}` };
  if (LIFECYCLE[type]) return { ...base, lifecycle: LIFECYCLE[type], vendor_event: type };
  const event = ROUTE_EVENT[type];
  if (!event) return null;
  let data = {};
  try { data = JSON.parse(atob(String(message.data || '').slice(0, 8192))); } catch { /* names only */ }
  const changed = data && typeof data === 'object' ? Object.values(data).find(v => typeof v?.name === 'string') : null;
  return {
    ...base, vendor_event: event,
    data: {
      provider: 'google', event, subscription: subscriptionId, ...(a['ce-subject'] ? { subject: cut(a['ce-subject'], 300) } : {}),
      ...(a['ce-time'] ? { time: cut(a['ce-time'], 40) } : {}), ...(changed ? { item: { name: cut(changed.name, 300) } } : {})
    }
  };
}
