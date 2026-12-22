/**
 * Microsoft Graph change-notification subscriptions for VX4(a) event routes (task B15 MS4,
 * B17 VX4; todo/microsoft_integration.md §8.1). Basic notifications only (no resource data, no
 * encryption certificate). The shared lifecycle (create, ⅔-lifetime renewal, removal, receipt) is
 * in `watches.js`, the alarm's fetch and catch-up in `watch-sync.js`; this file only knows Graph's
 * resources, lifetimes and calls.
 *
 * Mail and calendar notifications name the item, so the alarm reads it (`fetchItem`). Drive and
 * list notifications only say "something changed", so those routes keep a delta link and list
 * the changes (`changes`), which also catches up after `missed` or a recreated subscription.
 */
import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { applyEntraWatchRoster } from './entra-watch-roster.js';
import { MINUTE } from '../../utils/time.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const ID = '[A-Za-z0-9!._=-]{1,200}';
const GUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

// Graph's maximum subscription lifetimes, less ten minutes of margin (Graph docs, "subscription
// lifetime"): Outlook mail and events 10,080 minutes; drive root and lists 42,300 minutes;
// Entra directory users and group members 4,230 minutes (MS3 §12.3).
const SOURCES = [
  { re: /^me\/messages$/, kind: 'mail', action: 'ms:mail:read', resources: () => ['mailbox:me'], minutes: 10_070 },
  { re: new RegExp(`^me/mailFolders/(${ID})/messages$`), kind: 'mail', action: 'ms:mail:read', resources: () => ['mailbox:me'], minutes: 10_070 },
  { re: /^me\/events$/, kind: 'calendar', action: 'ms:calendar:read', resources: () => ['calendar:me'], minutes: 10_070 },
  { re: new RegExp(`^drives/(${ID})/root$`), kind: 'file', action: 'ms:files:read', resources: m => [`drive:${m[1]}`], minutes: 42_290 },
  { re: new RegExp(`^sites/(${ID})/lists/(${ID})$`), kind: 'list', action: 'ms:lists:read', resources: m => [`list:${m[1]}/${m[2]}`], minutes: 42_290 },
  { re: new RegExp(`^groups/(${GUID})/members$`), kind: 'group', action: 'ms:directory:read', resources: m => [`group:${m[1].toLowerCase()}`], minutes: 4_220 },
  { re: new RegExp(`^users/(${GUID})$`), kind: 'user', action: 'ms:directory:read', resources: m => [`user:${m[1].toLowerCase()}`], minutes: 4_220 }
];

const MICROSOFT_ROUTE_EVENTS = new Set(['*', 'created', 'updated', 'deleted']);

/** Who joined or left a group, from Graph's member delta (50 at most), or null without one. */
function memberChanges(delta) {
  if (!Array.isArray(delta)) return null;
  return delta.slice(0, 50)
    .filter(e => typeof e?.id === 'string' && e.id.length <= 64)
    .map(e => ({ id: e.id.toLowerCase(), removed: Boolean(e['@removed']) }));
}

// The few fields an event carries about the changed item (the J7 data stays ≤ 2 KiB).
const cut = (v, len = 200) => typeof v === 'string' ? v.slice(0, len) : undefined;
const when = t => cut(t?.dateTime ? `${t.dateTime}${t.timeZone && t.timeZone !== 'UTC' ? ` ${t.timeZone}` : ''}` : t, 64);
const FETCH = {
  mail: {
    path: id => `me/messages/${encodeURIComponent(id)}?$select=subject,from,receivedDateTime,importance,hasAttachments,webLink`,
    trim: m => ({ id: cut(m.id), subject: cut(m.subject), from: cut(m.from?.emailAddress?.address, 120), received_at: cut(m.receivedDateTime, 40), importance: cut(m.importance, 16), has_attachments: m.hasAttachments === true, web_link: cut(m.webLink, 400) })
  },
  calendar: {
    path: id => `me/events/${encodeURIComponent(id)}?$select=subject,start,end,organizer,isCancelled,webLink`,
    trim: e => ({ id: cut(e.id), subject: cut(e.subject), start: when(e.start), end: when(e.end), organizer: cut(e.organizer?.emailAddress?.address, 120), cancelled: e.isCancelled === true, web_link: cut(e.webLink, 400) })
  },
  user: {
    path: id => `users/${encodeURIComponent(id)}?$select=id,accountEnabled,userType,userPrincipalName`,
    trim: u => ({ id: cut(u.id), account_enabled: u.accountEnabled !== false, user_type: cut(u.userType, 32), upn: cut(u.userPrincipalName, 200) })
  }
};
const DELTA = { file: resource => `${resource}/delta`, list: resource => `${resource}/items/delta` };
const MAX_CHANGES = 25;
const MAX_PAGES = 3;

async function digest(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** A Graph delta link or next link must stay on Graph (it is fetched with the owner's token). */
function graphUrl(url) {
  assert(typeof url === 'string' && url.startsWith(`${GRAPH}/`) && url.length <= 4096, 'microsoft_502', 'Graph returned an unexpected link', 502);
  return url;
}

/** One changed driveItem or listItem → an event (Graph's delta says nothing of created vs updated). */
async function changeOf(watch, it) {
  const deleted = Boolean(it.deleted);
  const created = !deleted && it.createdDateTime && it.createdDateTime === it.lastModifiedDateTime;
  const event = deleted ? 'deleted' : created ? 'created' : 'updated';
  const version = it.cTag || it.eTag || it.lastModifiedDateTime || '';
  return {
    delivery_id: `ms-${watch.id}-${await digest(`${it.id}|${version}|${event}`)}`, vendor_event: event,
    data: {
      provider: 'microsoft', subscription_id: cut(watch.id, 128), event, resource: cut(watch.source.resource),
      item: {
        id: cut(it.id), ...(it.name ? { name: cut(it.name) } : {}), ...(it.webUrl ? { web_url: cut(it.webUrl, 400) } : {}),
        ...(it.lastModifiedDateTime ? { modified_at: cut(it.lastModifiedDateTime, 40) } : {}),
        ...(Number.isFinite(it.size) ? { size: it.size } : {}), ...(it.folder ? { folder: true } : {}), ...(deleted ? { deleted: true } : {})
      }
    }
  };
}

async function graphCall(env, token, method, path, body) {
  const res = await vendorFetch(env)(path.startsWith(`${GRAPH}/`) ? path : `${GRAPH}/${path}`, {
    method, redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (res.ok) return data;
  const message = String(data.error?.message || `Graph answered HTTP ${res.status}`).slice(0, 300);
  if (res.status === 404) assert(false, 'microsoft_watch_gone', message, 404);
  if (res.status === 410) assert(false, 'microsoft_resync_required', message, 410);
  if (res.status === 401) assert(false, 'microsoft_invalid_grant', message, 401);
  assert(false, `microsoft_${res.status}`, message, res.status === 429 ? 429 : 502, { microsoft: { code: data.error?.code } });
}

const iso = ms => new Date(ms).toISOString();

export default {
  events: MICROSOFT_ROUTE_EVENTS,
  receiver: 'notifications',

  /** `sync`: list changes from a delta link; `fetch`: read the item a notification names. */
  mode(source) { return DELTA[source.kind] ? 'sync' : 'fetch'; },

  /** Read the item a notification named, trimmed (null when the notification names none). */
  async fetchItem(env, token, watch, fetch) {
    const f = FETCH[watch.source.kind];
    if (!f || !fetch?.id) return null;
    return f.trim(await graphCall(env, token, 'GET', f.path(fetch.id)));
  },

  /** A delta link for "from now on" (Graph's `token=latest`: no items, just the link). */
  async initialCursor(env, token, source) {
    const page = await graphCall(env, token, 'GET', `${DELTA[source.kind](source.resource)}?token=latest`);
    return graphUrl(page['@odata.deltaLink']);
  },

  /**
   * What changed since the cursor: at most 25 items over three pages. `more` means the cursor is a
   * next link (call again); otherwise it is the new delta link. A 410 restarts from now with one
   * `resync` event, since what changed in the gap can no longer be listed.
   */
  async changes(env, token, watch) {
    if (!watch.cursor) return { items: [], cursor: await this.initialCursor(env, token, watch.source) };
    let url = graphUrl(watch.cursor);
    const items = [];
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await graphCall(env, token, 'GET', url);
        for (const it of Array.isArray(data.value) ? data.value : []) {
          if (it?.root || typeof it?.id !== 'string') continue;
          items.push(await changeOf(watch, it));
        }
        if (data['@odata.deltaLink']) return { items, cursor: graphUrl(data['@odata.deltaLink']) };
        url = graphUrl(data['@odata.nextLink']);
        if (items.length >= MAX_CHANGES) break;
      }
      return { items, cursor: url, more: true };
    } catch (err) {
      if (err.code !== 'microsoft_resync_required') throw err;
      const cursor = await this.initialCursor(env, token, watch.source);
      return { items: [{ delivery_id: `ms-${watch.id}-resync-${await digest(cursor)}`, vendor_event: 'updated', data: { provider: 'microsoft', subscription_id: cut(watch.id, 128), event: 'resync', resource: cut(watch.source.resource) } }], cursor };
    }
  },

  /** `{ resource }` → what to check and how long a subscription may live. */
  parseSource(source) {
    const resource = typeof source?.resource === 'string' ? source.resource.replace(/^\/+/, '').replace(/^v1\.0\//, '') : '';
    for (const s of SOURCES) {
      const m = s.re.exec(resource);
      if (m) return { resource, kind: s.kind, action: s.action, resources: s.resources(m), lifetime_ms: s.minutes * MINUTE };
    }
    assert(false, 'invalid_route', 'source.resource must be me/messages, me/mailFolders/<id>/messages, me/events, drives/<id>/root, sites/<site>/lists/<list>, groups/<guid>/members or users/<guid>');
  },

  /** Create a Graph subscription; Graph checks the notification URL (validation echo) before answering. */
  async create(env, token, { source, events, urls, secret, now }) {
    const changeType = events.includes('*') ? 'created,updated,deleted' : events.join(',');
    const sub = await graphCall(env, token, 'POST', 'subscriptions', {
      changeType, resource: source.resource,
      notificationUrl: urls.notify, lifecycleNotificationUrl: urls.lifecycle,
      expirationDateTime: iso(now + source.lifetime_ms), clientState: secret
    });
    assert(typeof sub.id === 'string' && sub.id.length <= 128, 'microsoft_502', 'Graph returned no subscription id', 502);
    // A new subscription carries the new clientState (rotated); an extension keeps the old one.
    return { id: sub.id, expires_at: Date.parse(sub.expirationDateTime) || now + source.lifetime_ms, rotated: true };
  },

  /** Extend a subscription in place (`reauthorizationRequired` and the ⅔-lifetime renewal). */
  async renew(env, token, watch, { now }) {
    const sub = await graphCall(env, token, 'PATCH', `subscriptions/${encodeURIComponent(watch.id)}`, { expirationDateTime: iso(now + watch.lifetime_ms) });
    return { id: watch.id, expires_at: Date.parse(sub.expirationDateTime) || now + watch.lifetime_ms, rotated: false };
  },

  async remove(env, token, watch) {
    try { await graphCall(env, token, 'DELETE', `subscriptions/${encodeURIComponent(watch.id)}`); } catch (err) { if (err.code !== 'microsoft_watch_gone') throw err; }
  },

  applyRoster: applyEntraWatchRoster,

  /**
   * One Graph notification (or lifecycle notification) → what the ProviderDO matches and trims.
   * Graph sends no delivery id; a retry repeats the same item, so its digest is the dedupe key.
   */
  async item(n, { lifecycle }) {
    const raw = new TextEncoder().encode(JSON.stringify(n));
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', raw))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
    const isDirectory = !lifecycle && typeof n.resource === 'string' && /^(?:v1\.0\/)?(?:groups|users)\//i.test(n.resource.replace(/^\/+/, ''));
    const membersDelta = memberChanges(n.resourceData?.['members@delta']);
    const resourceId = typeof n.resourceData?.id === 'string' ? cut(n.resourceData.id) : undefined;
    const shouldFetch = (!lifecycle && n.changeType !== 'deleted' && Boolean(resourceId)) || isDirectory;
    return {
      watch_id: cut(n.subscriptionId, 128), secret: cut(n.clientState, 256), delivery_id: `ms-${hash}`,
      ...(shouldFetch ? { fetch: { id: resourceId || '' } } : {}),
      lifecycle: lifecycle ? cut(n.lifecycleEvent, 40) : undefined,
      vendor_event: lifecycle ? cut(n.lifecycleEvent, 40) : cut(n.changeType, 40),
      data: {
        provider: 'microsoft', subscription_id: cut(n.subscriptionId, 128),
        event: lifecycle ? `lifecycle.${cut(n.lifecycleEvent, 40)}` : cut(n.changeType, 40),
        ...(n.resource ? { resource: cut(n.resource) } : {}),
        ...(resourceId ? { resource_id: resourceId } : {}),
        ...(n.tenantId ? { tenant_id: cut(n.tenantId, 64) } : {}),
        ...(membersDelta?.length ? { members_delta: membersDelta } : {})
      }
    };
  }
};
