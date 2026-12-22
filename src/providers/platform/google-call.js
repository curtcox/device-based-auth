/**
 * Shared Google REST API caller for watch channels, Forms watches, Workspace Events subscriptions
 * and Gmail mailbox watches.
 */
import { assert } from '../../utils/errors.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';

const API = 'https://www.googleapis.com';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';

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
