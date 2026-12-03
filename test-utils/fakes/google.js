/**
 * Reusable in-process fake of Google OAuth 2.0 + Workspace APIs (STATUS B17 VX14, B16 GO1).
 * No test talks to oauth2.googleapis.com or *.googleapis.com.
 */
import { b64u } from '../../packages/verify/src/jose.js';

const GOOGLE_HOSTS = new Set([
  'oauth2.googleapis.com', 'openidconnect.googleapis.com', 'www.googleapis.com',
  'gmail.googleapis.com', 'sheets.googleapis.com', 'docs.googleapis.com',
  'slides.googleapis.com', 'tasks.googleapis.com', 'forms.googleapis.com', 'chat.googleapis.com',
  'photospicker.googleapis.com', 'lh3.googleusercontent.com'
]);

export function createFakeGoogle({
  clientId = 'google-operator-client-id.apps.googleusercontent.com',
  clientSecret = 'google-operator-client-secret',
  now = () => Date.now()
} = {}) {
  const codes = new Map();
  const refreshTokens = new Map();
  const accessTokens = new Map();
  const revokedTokens = new Set();
  const channels = new Map();
  let resourceCounter = 1;
  const requests = [];
  const handlers = [];
  let throttleNext = null;
  let etagCounter = 1;

  const tok = prefix => `${prefix}_${b64u(crypto.getRandomValues(new Uint8Array(16)))}`;
  const json = (data, status = 200, headers = {}) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });

  function addCode(code, {
    user = { sub: '109876543210987654321', email: 'alice@workspace.example', hd: 'workspace.example' },
    scopes = [
      'openid', 'email',
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/calendar.events.readonly',
      'https://www.googleapis.com/auth/drive.file',
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/documents',
      'https://www.googleapis.com/auth/presentations',
      'https://www.googleapis.com/auth/tasks',
      'https://www.googleapis.com/auth/forms.responses.readonly',
      'https://www.googleapis.com/auth/chat.messages.create',
      'https://www.googleapis.com/auth/photospicker.mediaitems.readonly'
    ]
  } = {}) {
    codes.set(code, { user, scopes });
  }

  async function fetcher(url, init = {}) {
    const u = new URL(String(url));
    if (!GOOGLE_HOSTS.has(u.hostname)) return null;
    const method = (init.method || 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    const bytes = init.body instanceof Uint8Array ? init.body : typeof init.body === 'string' ? new TextEncoder().encode(init.body) : null;
    const rawBody = bytes ? new TextDecoder().decode(bytes) : '';
    requests.push({ method, url: u.toString(), headers, rawBody, bytes });

    if (u.hostname === 'oauth2.googleapis.com' && u.pathname === '/revoke' && method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(rawBody).entries());
      revokedTokens.add(form.token);
      refreshTokens.delete(form.token);
      accessTokens.delete(form.token);
      return json({ revoked: true });
    }

    if (u.hostname === 'oauth2.googleapis.com' && u.pathname === '/token' && method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(rawBody).entries());
      if (form.client_id !== clientId || form.client_secret !== clientSecret) {
        return json({ error: 'invalid_client', error_description: 'Bad client credentials' }, 401);
      }
      if (form.grant_type === 'authorization_code') {
        const entry = codes.get(form.code);
        if (!entry) return json({ error: 'invalid_grant', error_description: 'Invalid code' }, 400);
        codes.delete(form.code);
        const access_token = tok('ya29');
        const refresh_token = tok('1//r');
        accessTokens.set(access_token, { ...entry, expires_at: now() + 3600_000 });
        refreshTokens.set(refresh_token, entry);
        return json({ access_token, refresh_token, token_type: 'Bearer', expires_in: 3600, scope: entry.scopes.join(' ') });
      }
      if (form.grant_type === 'refresh_token') {
        const entry = refreshTokens.get(form.refresh_token);
        if (!entry) return json({ error: 'invalid_grant', error_description: 'Token revoked' }, 400);
        const access_token = tok('ya29');
        accessTokens.set(access_token, { ...entry, expires_at: now() + 3600_000 });
        return json({ access_token, token_type: 'Bearer', expires_in: 3600, scope: entry.scopes.join(' ') });
      }
    }

    if (throttleNext) {
      const t = throttleNext; throttleNext = null;
      return json({ error: { code: 429, message: 'Rate Limit Exceeded' } }, 429, { 'Retry-After': String(t) });
    }

    const bearer = (headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const rec = accessTokens.get(bearer);
    if (!rec || rec.expires_at <= now()) return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);

    // Responses a test registered with on(): the first whose method and path+query match.
    for (const h of handlers) {
      if (h.method === method && h.re.test(`${u.pathname}${u.search}`)) return h.fn(u, rawBody);
    }

    // Push channels (GO4): Calendar events and Drive files, and channels.stop.
    if (u.hostname === 'www.googleapis.com' && method === 'POST' && /\/(?:events|files\/[^/]+)\/watch$/.test(u.pathname)) {
      const body = JSON.parse(rawBody || '{}');
      if (body.type !== 'web_hook' || !/^(?:https:\/\/|http:\/\/localhost[:/])/.test(body.address || '')) return json({ error: { code: 400, message: 'Invalid channel' } }, 400);
      if (channels.has(body.id)) return json({ error: { code: 400, message: 'Channel id not unique' } }, 400);
      const max = u.pathname.includes('/files/') ? 86_400_000 : 7 * 86_400_000;
      const expiration = Math.min(Number(body.expiration) || now() + max, now() + max);
      const resourceId = `res-${resourceCounter++}`;
      channels.set(body.id, { ...body, resourceId, expiration, resourceUri: u.toString().replace(/\/watch$/, '') });
      return json({ kind: 'api#channel', id: body.id, resourceId, resourceUri: channels.get(body.id).resourceUri, expiration: String(expiration) });
    }
    if (u.hostname === 'www.googleapis.com' && method === 'POST' && /\/channels\/stop$/.test(u.pathname)) {
      const body = JSON.parse(rawBody || '{}');
      const ch = channels.get(body.id);
      if (!ch || ch.resourceId !== body.resourceId) return json({ error: { code: 404, message: 'Channel not found' } }, 404);
      channels.delete(body.id);
      return new Response(null, { status: 204 });
    }

    if (u.hostname === 'openidconnect.googleapis.com' && u.pathname === '/v1/userinfo') {
      return json(rec.user);
    }
    if (method === 'GET') {
      const etag = `"google-etag-${etagCounter}"`;
      if (headers['if-none-match'] === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return json({ host: u.hostname, path: u.pathname, items: [{ id: 'g-1' }] }, 200, { ETag: etag });
    }
    let body = null;
    try { body = rawBody ? JSON.parse(rawBody) : null; } catch { /* raw */ }
    return json({ ok: true, host: u.hostname, path: u.pathname, method, received: body }, 200);
  }

  return {
    clientId, clientSecret, requests, revokedTokens, accessTokens, refreshTokens,
    addCode, channels,
    /** The headers Google sends on a channel call. */
    channelHeaders(id, { state = 'exists', number = 2, token } = {}) {
      const ch = channels.get(id);
      return { 'X-Goog-Channel-ID': id, 'X-Goog-Channel-Token': token ?? ch.token, 'X-Goog-Resource-State': state, 'X-Goog-Message-Number': String(number), 'X-Goog-Resource-ID': ch.resourceId, 'X-Goog-Resource-URI': ch.resourceUri, 'X-Goog-Channel-Expiration': new Date(ch.expiration).toUTCString() };
    },
    /** Answer `method` requests whose path and query match `re` with `fn(url, rawBody)` → Response or JSON value. */
    on(method, re, fn) { handlers.push({ method, re, fn: async (url, raw) => { const out = await fn(url, raw); return out instanceof Response ? out : json(out); } }); },
    throttleOnce(retryAfter = 60) { throttleNext = retryAfter; },
    bumpEtag() { etagCounter++; },
    fetcher
  };
}
