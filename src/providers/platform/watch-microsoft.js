/**
 * Microsoft Graph change-notification subscriptions for VX4(a) event routes (STATUS B15 MS4,
 * B17 VX4; todo/microsoft_integration.md §8.1). Basic notifications only (no resource data, no
 * encryption certificate). The shared lifecycle (create, ⅔-lifetime renewal, removal, receipt) is
 * in `watches.js`; this file only knows Graph's resources, lifetimes and calls.
 */
import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const MINUTE = 60_000;
const ID = '[A-Za-z0-9!._=-]{1,200}';

// Graph's maximum subscription lifetimes, less ten minutes of margin (Graph docs, "subscription
// lifetime"): Outlook mail and events 10,080 minutes; drive root and lists 42,300 minutes.
const SOURCES = [
  { re: /^me\/messages$/, kind: 'mail', action: 'ms:mail:read', resources: () => ['mailbox:me'], minutes: 10_070 },
  { re: new RegExp(`^me/mailFolders/(${ID})/messages$`), kind: 'mail', action: 'ms:mail:read', resources: () => ['mailbox:me'], minutes: 10_070 },
  { re: /^me\/events$/, kind: 'calendar', action: 'ms:calendar:read', resources: () => ['calendar:me'], minutes: 10_070 },
  { re: new RegExp(`^drives/(${ID})/root$`), kind: 'file', action: 'ms:files:read', resources: m => [`drive:${m[1]}`], minutes: 42_290 },
  { re: new RegExp(`^sites/(${ID})/lists/(${ID})$`), kind: 'list', action: 'ms:lists:read', resources: m => [`list:${m[1]}/${m[2]}`], minutes: 42_290 }
];

export const MICROSOFT_ROUTE_EVENTS = new Set(['*', 'created', 'updated', 'deleted']);

async function graphCall(env, token, method, path, body) {
  const res = await vendorFetch(env)(`${GRAPH}/${path}`, {
    method, redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (res.ok) return data;
  const message = String(data.error?.message || `Graph answered HTTP ${res.status}`).slice(0, 300);
  if (res.status === 404) assert(false, 'microsoft_watch_gone', message, 404);
  if (res.status === 401) assert(false, 'microsoft_invalid_grant', message, 401);
  assert(false, `microsoft_${res.status}`, message, res.status === 429 ? 429 : 502, { microsoft: { code: data.error?.code } });
}

const iso = ms => new Date(ms).toISOString();

export default {
  events: MICROSOFT_ROUTE_EVENTS,
  receiver: 'notifications',

  /** `{ resource }` → what to check and how long a subscription may live. */
  parseSource(source) {
    const resource = typeof source?.resource === 'string' ? source.resource.replace(/^\/+/, '').replace(/^v1\.0\//, '') : '';
    for (const s of SOURCES) {
      const m = s.re.exec(resource);
      if (m) return { resource, kind: s.kind, action: s.action, resources: s.resources(m), lifetime_ms: s.minutes * MINUTE };
    }
    assert(false, 'invalid_route', 'source.resource must be me/messages, me/mailFolders/<id>/messages, me/events, drives/<id>/root or sites/<site>/lists/<list>');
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

  /**
   * One Graph notification (or lifecycle notification) → what the ProviderDO matches and trims.
   * Graph sends no delivery id; a retry repeats the same item, so its digest is the dedupe key.
   */
  async item(n, { lifecycle }) {
    const cut = (v, len = 200) => typeof v === 'string' ? v.slice(0, len) : undefined;
    const raw = new TextEncoder().encode(JSON.stringify(n));
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', raw))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
    return {
      watch_id: cut(n.subscriptionId, 128), secret: cut(n.clientState, 256), delivery_id: `ms-${digest}`,
      lifecycle: lifecycle ? cut(n.lifecycleEvent, 40) : undefined,
      vendor_event: lifecycle ? cut(n.lifecycleEvent, 40) : cut(n.changeType, 40),
      data: {
        provider: 'microsoft', subscription_id: cut(n.subscriptionId, 128),
        event: lifecycle ? `lifecycle.${cut(n.lifecycleEvent, 40)}` : cut(n.changeType, 40),
        ...(n.resource ? { resource: cut(n.resource) } : {}),
        ...(n.resourceData?.id ? { resource_id: cut(n.resourceData.id) } : {}),
        ...(n.tenantId ? { tenant_id: cut(n.tenantId, 64) } : {})
      }
    };
  }
};
