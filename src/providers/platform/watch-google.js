/**
 * Google push-notification channels for VX4(a) event routes (task B16 GO4, B17 VX4;
 * todo/google_integration.md §8.1): Calendar events and Drive files by `web_hook` channels.
 * Channels cannot be extended, so renewal opens a new channel (new id and token) and stops the old.
 * Forms responses come through the operator's Pub/Sub topic instead (`watch-google-forms.js`,
 * `pubsub-push.js`), and so do Chat and Meet spaces by the Workspace Events API
 * (`watch-google-events.js`), and Gmail mailboxes on workspace links (`watch-google-gmail.js`). The shared lifecycle is in `watches.js`, the alarm's fetch and catch-up in
 * `watch-sync.js`.
 *
 * Channel calls carry no item: for a Drive file the alarm reads the file's metadata; for a
 * Calendar it lists what changed since the route's sync token (`events.list?syncToken=`), which
 * also catches up after any gap.
 */
import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import forms, { FORM_RE } from './watch-google-forms.js';
import workspaceEvents, { EVENTS_API_EVENTS, isEventsSource, parseEventsSource } from './watch-google-events.js';
import gmail, { GMAIL_EVENTS, parseMailboxSource } from './watch-google-gmail.js';
import { HOUR } from '../../utils/time.js';

const API = 'https://www.googleapis.com';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const ID = '[A-Za-z0-9@._%+-]{1,200}';

// Requested lifetimes: Calendar channels a week; Drive file channels at most a day.
const SOURCES = {
  calendar: { re: new RegExp(`^calendar:(${ID})$`), action: 'google:calendar:read', path: id => `calendar/v3/calendars/${encodeURIComponent(id)}/events/watch`, stop: 'calendar/v3/channels/stop', hours: 168 },
  file: { re: new RegExp(`^file:(${ID})$`), action: 'google:drive:read', path: id => `drive/v3/files/${encodeURIComponent(id)}/watch`, stop: 'drive/v3/channels/stop', hours: 24 }
};

// Calendar sends exists/not_exists; Drive sends update/trash/untrash/remove/change. Both send a
// `sync` message when a channel opens, which is never delivered.
// Forms sends `response` (one per submitted or edited response, listed by the alarm); Chat and
// Meet spaces send `chat.message.created`, `meet.transcript.fileGenerated`, ….
export const GOOGLE_ROUTE_EVENTS = new Set(['*', 'exists', 'not_exists', 'update', 'add', 'remove', 'trash', 'untrash', 'change', 'response', ...EVENTS_API_EVENTS, ...GMAIL_EVENTS]);

/** One Google API call with the owner's token; `path` is under www.googleapis.com unless it is a full URL. */
export async function googleCall(env, token, path, body, method) {
  const res = await vendorFetch(env)(path.startsWith('https://') ? path : `${API}/${path}`, {
    method: method || (body === undefined ? 'GET' : 'POST'), redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (res.ok) return data;
  const message = String(data.error?.message || `Google answered HTTP ${res.status}`).slice(0, 300);
  if (res.status === 404) assert(false, 'google_watch_gone', message, 404);
  if (res.status === 410) assert(false, 'google_resync_required', message, 410);
  if (res.status === 401) assert(false, 'google_invalid_grant', message, 401);
  assert(false, `google_${res.status}`, message, res.status === 429 ? 429 : 502, { google: { code: data.error?.status } });
}

const cut = (v, len = 200) => typeof v === 'string' ? v.slice(0, len) : undefined;
const MAX_CHANGES = 25;
const MAX_PAGES = 3;
const FIRST_SYNC_PAGES = 4;
const eventsPath = id => `calendar/v3/calendars/${encodeURIComponent(id)}/events`;
const at = t => cut(t?.dateTime || t?.date, 64);

/** One changed Calendar event → an event named like the channel's states (exists / not_exists). */
function changeOf(watch, e) {
  const gone = e.status === 'cancelled';
  return {
    delivery_id: `goog-${watch.source.id}-${cut(e.id, 100)}-${cut(e.updated || e.etag || '', 40)}`.slice(0, 300), vendor_event: gone ? 'not_exists' : 'exists',
    data: {
      provider: 'google', channel_id: cut(watch.id, 64), event: gone ? 'not_exists' : 'exists', resource: cut(watch.source.resource),
      item: { id: cut(e.id), ...(e.summary ? { summary: cut(e.summary) } : {}), ...(at(e.start) ? { start: at(e.start) } : {}), ...(at(e.end) ? { end: at(e.end) } : {}),
        ...(e.organizer?.email ? { organizer: cut(e.organizer.email, 120) } : {}), ...(e.updated ? { updated_at: cut(e.updated, 40) } : {}),
        ...(e.htmlLink ? { web_link: cut(e.htmlLink, 400) } : {}), ...(gone ? { cancelled: true } : {}) }
    }
  };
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

  /** `sync`: list a Calendar's changes from its sync token; `fetch`: read a Drive file's metadata. */
  mode(source) { return ['calendar', 'form', 'mailbox'].includes(source.kind) ? 'sync' : 'fetch'; },

  async fetchItem(env, token, watch) {
    if (watch.source.kind !== 'file') return null;
    const f = await googleCall(env, token, `drive/v3/files/${encodeURIComponent(watch.source.id)}?fields=id,name,mimeType,modifiedTime,webViewLink,trashed,size&supportsAllDrives=true`);
    return { id: cut(f.id), name: cut(f.name), mime_type: cut(f.mimeType, 100), modified_at: cut(f.modifiedTime, 40), web_link: cut(f.webViewLink, 400), trashed: f.trashed === true, ...(f.size ? { size: Number(f.size) || 0 } : {}) };
  },

  /**
   * The Calendar's sync token: a full listing of only the tokens (`fields`), at most four pages of
   * 2,500 events. A larger calendar gets none, and its routes deliver channel calls as they come.
   */
  async initialCursor(env, token, source) {
    if (source.kind === 'form') return forms.initialCursor();
    if (source.kind === 'mailbox') return gmail.initialCursor(env, token, source);
    let page = null;
    for (let n = 0; n < FIRST_SYNC_PAGES; n++) {
      const data = await googleCall(env, token, `${eventsPath(source.id)}?showDeleted=true&maxResults=2500&fields=nextPageToken,nextSyncToken${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
      if (typeof data.nextSyncToken === 'string') return { sync_token: data.nextSyncToken.slice(0, 2048) };
      page = typeof data.nextPageToken === 'string' ? data.nextPageToken.slice(0, 2048) : null;
      if (!page) break;
    }
    return null;
  },

  /**
   * Events changed since the sync token: at most 25 over three pages (`more` keeps the page token).
   * A 410 means the token expired: start again from now with one `resync` event.
   */
  async changes(env, token, watch) {
    if (watch.source.kind === 'form') return forms.changes(env, token, watch);
    if (watch.source.kind === 'mailbox') return gmail.changes(env, token, watch);
    const c = watch.cursor;
    if (!c?.sync_token) return { items: [], cursor: await this.initialCursor(env, token, watch.source) };
    const items = [];
    let page = c.page_token || null;
    try {
      for (let n = 0; n < MAX_PAGES; n++) {
        const data = await googleCall(env, token, `${eventsPath(watch.source.id)}?showDeleted=true&maxResults=50&syncToken=${encodeURIComponent(c.sync_token)}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
        for (const e of Array.isArray(data.items) ? data.items : []) if (typeof e?.id === 'string') items.push(changeOf(watch, e));
        if (typeof data.nextSyncToken === 'string') return { items, cursor: { sync_token: data.nextSyncToken.slice(0, 2048) } };
        page = typeof data.nextPageToken === 'string' ? data.nextPageToken.slice(0, 2048) : null;
        assert(page, 'google_502', 'Google returned neither a page nor a sync token', 502);
        if (items.length >= MAX_CHANGES) break;
      }
      return { items, cursor: { sync_token: c.sync_token, page_token: page }, more: true };
    } catch (err) {
      if (err.code !== 'google_resync_required') throw err;
      const cursor = await this.initialCursor(env, token, watch.source);
      return { items: [{ delivery_id: `goog-${watch.source.id}-resync-${Date.now()}`.slice(0, 300), vendor_event: 'exists', data: { provider: 'google', channel_id: cut(watch.id, 64), event: 'resync', resource: cut(watch.source.resource) } }], cursor };
    }
  },

  /**
   * `{ resource: "calendar:<id>" | "file:<id>" | "form:<id>" | "space:<id>" | "meet:<id>" | "mailbox:<email>" }`
   * → what to check and how long a watch may live. A mailbox is watched on a workspace link (`link_id`).
   */
  parseSource(source) {
    const resource = typeof source?.resource === 'string' ? source.resource : '';
    if (FORM_RE.test(resource)) return forms.parseSource(resource);
    const events = parseEventsSource(resource) || parseMailboxSource(resource);
    if (events) return events;
    for (const [kind, s] of Object.entries(SOURCES)) {
      const m = s.re.exec(resource);
      if (m) return { resource, kind, id: m[1], action: s.action, resources: [resource], lifetime_ms: s.hours * HOUR };
    }
    assert(false, 'invalid_route', 'source.resource must be calendar:<id>, file:<id>, form:<id>, space:<id>, meet:<id> or mailbox:<email>');
  },

  async create(env, token, args) {
    if (args.source.kind === 'form') return forms.create(env, token, args);
    if (isEventsSource(args.source)) return workspaceEvents.create(env, token, args);
    if (args.source.kind === 'mailbox') return gmail.create(env, token, args);
    const { source, urls, secret, channelId, now } = args;
    return { ...(await open(env, token, source, { urls, secret, channelId, now })), rotated: true };
  },

  /** Open a replacement channel, then stop the old one (best effort: it expires anyway). */
  async renew(env, token, watch, args) {
    if (watch.source.kind === 'form') return forms.renew(env, token, watch, args);
    if (isEventsSource(watch.source)) return workspaceEvents.renew(env, token, watch, args);
    if (watch.source.kind === 'mailbox') return gmail.renew(env, token, watch, args);
    const { urls, secret, channelId, now } = args;
    const next = await open(env, token, watch.source, { urls, secret, channelId, now });
    await this.remove(env, token, watch).catch(() => {});
    return { ...next, rotated: true };
  },

  async remove(env, token, watch) {
    if (watch.source.kind === 'form') return forms.remove(env, token, watch);
    if (isEventsSource(watch.source)) return workspaceEvents.remove(env, token, watch);
    if (watch.source.kind === 'mailbox') return gmail.remove(env, token, watch);
    try {
      await googleCall(env, token, SOURCES[watch.source.kind].stop, { id: watch.id, resourceId: watch.resource_id });
    } catch (err) { if (err.code !== 'google_watch_gone') throw err; }
  },

  /** One channel call (all in headers) → what the ProviderDO matches and trims; `sync` is ignored. */
  item(headers) {
    const h = name => headers.get(name) || '';
    const channel = cut(h('X-Goog-Channel-ID'), 64);
    const state = cut(h('X-Goog-Resource-State'), 40);
    const number = cut(h('X-Goog-Message-Number'), 24);
    if (!channel || !state || state === 'sync') return null;
    return {
      watch_id: channel, secret: cut(h('X-Goog-Channel-Token'), 256),
      delivery_id: `goog-${channel}-${number}`, vendor_event: state,
      ...(state === 'remove' || state === 'not_exists' ? {} : { fetch: {} }),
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
