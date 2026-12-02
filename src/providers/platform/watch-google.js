/**
 * Google push-notification channels for VX4(a) event routes (STATUS B16 GO4, B17 VX4;
 * todo/google_integration.md §8.1): Calendar events and Drive files by `web_hook` channels.
 * Channels cannot be extended, so renewal opens a new channel (new id and token) and stops the old.
 * Pub/Sub sources (Gmail watch, Workspace Events API, Forms) need the operator project (D35) and
 * come later. The shared lifecycle is in `watches.js`.
 */
import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';

const API = 'https://www.googleapis.com';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const HOUR = 3600_000;
const ID = '[A-Za-z0-9@._%+-]{1,200}';

// Requested lifetimes: Calendar channels a week; Drive file channels at most a day.
const SOURCES = {
  calendar: { re: new RegExp(`^calendar:(${ID})$`), action: 'google:calendar:read', path: id => `calendar/v3/calendars/${encodeURIComponent(id)}/events/watch`, stop: 'calendar/v3/channels/stop', hours: 168 },
  file: { re: new RegExp(`^file:(${ID})$`), action: 'google:drive:read', path: id => `drive/v3/files/${encodeURIComponent(id)}/watch`, stop: 'drive/v3/channels/stop', hours: 24 }
};

// Calendar sends exists/not_exists; Drive sends update/trash/untrash/remove/change. Both send a
// `sync` message when a channel opens, which is never delivered.
export const GOOGLE_ROUTE_EVENTS = new Set(['*', 'exists', 'not_exists', 'update', 'add', 'remove', 'trash', 'untrash', 'change']);

async function googleCall(env, token, path, body) {
  const res = await vendorFetch(env)(`${API}/${path}`, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify(body)
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (res.ok) return data;
  const message = String(data.error?.message || `Google answered HTTP ${res.status}`).slice(0, 300);
  if (res.status === 404) assert(false, 'google_watch_gone', message, 404);
  if (res.status === 401) assert(false, 'google_invalid_grant', message, 401);
  assert(false, `google_${res.status}`, message, res.status === 429 ? 429 : 502, { google: { code: data.error?.status } });
}

async function open(env, token, source, { urls, secret, channelId, now }) {
  const kind = SOURCES[source.kind];
  const ch = await googleCall(env, token, kind.path(source.id), {
    id: channelId, type: 'web_hook', address: urls.channels, token: secret,
    expiration: String(now + source.lifetime_ms)
  });
  assert(typeof ch.resourceId === 'string', 'google_502', 'Google returned no channel resource id', 502);
  return { id: channelId, resource_id: ch.resourceId.slice(0, 200), expires_at: Number(ch.expiration) || now + source.lifetime_ms };
}

export default {
  events: GOOGLE_ROUTE_EVENTS,
  receiver: 'channels',

  /** `{ resource: "calendar:<id>" | "file:<id>" }` → what to check and how long a channel may live. */
  parseSource(source) {
    const resource = typeof source?.resource === 'string' ? source.resource : '';
    for (const [kind, s] of Object.entries(SOURCES)) {
      const m = s.re.exec(resource);
      if (m) return { resource, kind, id: m[1], action: s.action, resources: [resource], lifetime_ms: s.hours * HOUR };
    }
    assert(false, 'invalid_route', 'source.resource must be calendar:<id> or file:<id>');
  },

  async create(env, token, { source, urls, secret, channelId, now }) {
    return { ...(await open(env, token, source, { urls, secret, channelId, now })), rotated: true };
  },

  /** Open a replacement channel, then stop the old one (best effort: it expires anyway). */
  async renew(env, token, watch, { urls, secret, channelId, now }) {
    const next = await open(env, token, watch.source, { urls, secret, channelId, now });
    await this.remove(env, token, watch).catch(() => {});
    return { ...next, rotated: true };
  },

  async remove(env, token, watch) {
    try {
      await googleCall(env, token, SOURCES[watch.source.kind].stop, { id: watch.id, resourceId: watch.resource_id });
    } catch (err) { if (err.code !== 'google_watch_gone') throw err; }
  },

  /** One channel call (all in headers) → what the ProviderDO matches and trims; `sync` is ignored. */
  item(headers) {
    const h = name => headers.get(name) || '';
    const cut = (v, len = 200) => v ? v.slice(0, len) : undefined;
    const channel = cut(h('X-Goog-Channel-ID'), 64);
    const state = cut(h('X-Goog-Resource-State'), 40);
    const number = cut(h('X-Goog-Message-Number'), 24);
    if (!channel || !state || state === 'sync') return null;
    return {
      watch_id: channel, secret: cut(h('X-Goog-Channel-Token'), 256),
      delivery_id: `goog-${channel}-${number}`, vendor_event: state,
      data: {
        provider: 'google', channel_id: channel, event: state,
        ...(h('X-Goog-Resource-ID') ? { resource_id: cut(h('X-Goog-Resource-ID')) } : {}),
        ...(h('X-Goog-Resource-URI') ? { resource_uri: cut(h('X-Goog-Resource-URI')) } : {}),
        ...(h('X-Goog-Changed') ? { changed: cut(h('X-Goog-Changed'), 100) } : {}),
        ...(number ? { message_number: number } : {})
      }
    };
  }
};
