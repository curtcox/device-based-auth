/**
 * Reusable in-process fake of Google OAuth 2.0 + Workspace APIs (STATUS B17 VX14, B16 GO1).
 * No test talks to oauth2.googleapis.com or *.googleapis.com.
 */
import { b64u, decodeJws, jwkThumbprint, verifyJws } from '../../packages/verify/src/jose.js';

const GOOGLE_HOSTS = new Set([
  'oauth2.googleapis.com', 'openidconnect.googleapis.com', 'www.googleapis.com',
  'gmail.googleapis.com', 'sheets.googleapis.com', 'docs.googleapis.com',
  'slides.googleapis.com', 'tasks.googleapis.com', 'forms.googleapis.com', 'chat.googleapis.com',
  'photospicker.googleapis.com', 'workspaceevents.googleapis.com', 'lh3.googleusercontent.com'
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
  // Forms watches (GO4 Pub/Sub source) by watch id, and each form's responses.
  const formWatches = new Map();
  const formResponses = new Map();
  // Workspace Events API subscriptions (GO4 Chat and Meet sources) by id.
  const subscriptions = new Map();
  let resourceCounter = 1;
  const requests = [];
  const handlers = [];
  const seenDpopJtis = new Set();
  let nextDpopNonce = null;
  let throttleNext = null;
  let etagCounter = 1;

  async function verifyTokenDpop(headerValue) {
    let decoded;
    try { decoded = decodeJws(headerValue); } catch { return { error: 'invalid_dpop_proof', description: 'Malformed DPoP proof' }; }
    if (decoded.header.typ !== 'dpop+jwt' || !decoded.header.jwk) return { error: 'invalid_dpop_proof', description: 'Bad DPoP header' };
    const verified = await verifyJws(headerValue, decoded.header.jwk).catch(() => null);
    if (!verified) return { error: 'invalid_dpop_proof', description: 'Bad DPoP signature' };
    const { htm, htu, jti, iat, nonce } = verified.payload;
    if (htm !== 'POST' || htu !== 'https://oauth2.googleapis.com/token' || typeof jti !== 'string' || !jti || typeof iat !== 'number') {
      return { error: 'invalid_dpop_proof', description: 'Bad DPoP claims' };
    }
    if (seenDpopJtis.has(jti)) return { error: 'invalid_dpop_proof', description: 'Replayed DPoP jti' };
    if (nextDpopNonce) {
      if (nonce !== nextDpopNonce) return { error: 'use_dpop_nonce', nonce: nextDpopNonce };
      nextDpopNonce = null;
    }
    seenDpopJtis.add(jti);
    return { jkt: await jwkThumbprint(decoded.header.jwk) };
  }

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
      'https://www.googleapis.com/auth/chat.messages.readonly',
      'https://www.googleapis.com/auth/meetings.space.readonly',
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
        let dpopJkt = null;
        if (headers.dpop) {
          const check = await verifyTokenDpop(headers.dpop);
          if (check.error === 'use_dpop_nonce') return json({ error: 'use_dpop_nonce', error_description: 'Supply DPoP-Nonce' }, 400, { 'DPoP-Nonce': check.nonce });
          if (check.error) return json({ error: check.error, error_description: check.description }, 400);
          dpopJkt = check.jkt;
        }
        codes.delete(form.code);
        const access_token = tok('ya29');
        const refresh_token = tok('1//r');
        accessTokens.set(access_token, { ...entry, expires_at: now() + 3600_000 });
        refreshTokens.set(refresh_token, { ...entry, ...(dpopJkt ? { dpopJkt } : {}) });
        return json({ access_token, refresh_token, token_type: 'Bearer', expires_in: 3600, scope: entry.scopes.join(' ') });
      }
      if (form.grant_type === 'refresh_token') {
        const entry = refreshTokens.get(form.refresh_token);
        if (!entry) return json({ error: 'invalid_grant', error_description: 'Token revoked' }, 400);
        if (entry.dpopJkt) {
          if (!headers.dpop) return json({ error: 'invalid_dpop_proof', error_description: 'DPoP proof required for bound refresh token' }, 400);
          const check = await verifyTokenDpop(headers.dpop);
          if (check.error === 'use_dpop_nonce') return json({ error: 'use_dpop_nonce', error_description: 'Supply DPoP-Nonce' }, 400, { 'DPoP-Nonce': check.nonce });
          if (check.error) return json({ error: check.error, error_description: check.description }, 400);
          if (check.jkt !== entry.dpopJkt) return json({ error: 'invalid_dpop_proof', error_description: 'DPoP key mismatch' }, 400);
        }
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

    // Forms watches publish to a Pub/Sub topic (seven days); responses are listed with `timestamp >=`.
    const watchPath = /^\/v1\/forms\/([^/]+)\/watches(?:\/([^/:]+)(:renew)?)?$/.exec(u.pathname);
    if (u.hostname === 'forms.googleapis.com' && watchPath) {
      const [, formId, watchId, renew] = watchPath;
      const expireTime = () => new Date(now() + 7 * 86_400_000).toISOString();
      if (method === 'POST' && !watchId) {
        const body = JSON.parse(rawBody || '{}');
        const id = u.searchParams.get('watchId');
        if (!/^[a-z][a-z0-9-]{3,62}$/.test(id || '') || formWatches.has(id)) return json({ error: { code: 400, message: 'Bad watch id' } }, 400);
        if (!/^projects\/[^/]+\/topics\/[^/]+$/.test(body.watch?.target?.topic?.topicName || '') || body.watch.eventType !== 'RESPONSES') return json({ error: { code: 400, message: 'Bad watch' } }, 400);
        formWatches.set(id, { id, formId, ...body.watch, expireTime: expireTime() });
        return json(formWatches.get(id));
      }
      const w = formWatches.get(watchId);
      if (!w || w.formId !== formId) return json({ error: { code: 404, message: 'Watch not found' } }, 404);
      if (method === 'POST' && renew) { w.expireTime = expireTime(); return json(w); }
      if (method === 'DELETE') { formWatches.delete(watchId); return json({}); }
    }
    // Workspace Events subscriptions answer with finished long-running operations.
    const subPath = /^\/v1\/subscriptions(?:\/([^/]+))?$/.exec(u.pathname);
    if (u.hostname === 'workspaceevents.googleapis.com' && subPath) {
      const expireTime = () => new Date(now() + 7 * 86_400_000).toISOString();
      const op = sub => json({ name: `operations/op-${resourceCounter++}`, done: true, response: { '@type': 'type.googleapis.com/google.apps.events.subscriptions.v1.Subscription', ...sub } });
      if (method === 'POST' && !subPath[1]) {
        const body = JSON.parse(rawBody || '{}');
        if (!/^\/\/(chat|meet)\.googleapis\.com\/spaces\/[^/]+$/.test(body.targetResource || '') || !/^projects\/[^/]+\/topics\/[^/]+$/.test(body.notificationEndpoint?.pubsubTopic || '') || !body.eventTypes?.length) return json({ error: { code: 400, message: 'Bad subscription' } }, 400);
        const id = `sub-${resourceCounter++}`;
        subscriptions.set(id, { ...body, name: `subscriptions/${id}`, state: 'ACTIVE', expireTime: expireTime() });
        return op(subscriptions.get(id));
      }
      const sub = subscriptions.get(subPath[1]);
      if (!sub) return json({ error: { code: 404, message: 'Subscription not found' } }, 404);
      if (method === 'PATCH' && u.searchParams.get('updateMask') === 'ttl') { sub.expireTime = expireTime(); return op(sub); }
      if (method === 'DELETE') { subscriptions.delete(subPath[1]); return op({}); }
    }
    const responsesPath = /^\/v1\/forms\/([^/]+)\/responses$/.exec(u.pathname);
    if (u.hostname === 'forms.googleapis.com' && responsesPath && method === 'GET') {
      const since = /^timestamp >= (\S+)$/.exec(u.searchParams.get('filter') || '')?.[1] || '';
      const all = (formResponses.get(responsesPath[1]) || []).filter(r => r.lastSubmittedTime >= since);
      const size = Number(u.searchParams.get('pageSize')) || 5000;
      const start = Number(u.searchParams.get('pageToken') || 0);
      const page = all.slice(start, start + size);
      return json({ responses: page, ...(start + size < all.length ? { nextPageToken: String(start + size) } : {}) });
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
    addCode, channels, formWatches, subscriptions,
    /** A form response submitted now (or at `at`), with `answers` question ids. */
    addFormResponse(formId, { id, email, answers = ['q1'], at = now() } = {}) {
      const list = formResponses.get(formId) || [];
      const time = new Date(at).toISOString();
      const r = { responseId: id || `resp-${list.length + 1}`, createTime: time, lastSubmittedTime: time, ...(email ? { respondentEmail: email } : {}), answers: Object.fromEntries(answers.map(q => [q, { questionId: q, textAnswers: { answers: [{ value: 'secret answer' }] } }])) };
      formResponses.set(formId, [...list, r]);
      return r;
    },
    /** The Pub/Sub push body a Forms watch's message arrives in. */
    /** A Workspace Events CloudEvent as Pub/Sub pushes it; `data` names the changed resource. */
    eventsPush(subId, type, data = {}, id = `ev-${resourceCounter++}`) {
      const sub = subscriptions.get(subId);
      return {
        message: {
          attributes: { 'ce-id': id, 'ce-source': `//workspaceevents.googleapis.com/subscriptions/${subId}`, 'ce-specversion': '1.0', 'ce-subject': sub?.targetResource ?? '', 'ce-time': new Date(now()).toISOString(), 'ce-type': type },
          data: btoa(JSON.stringify(data)), messageId: String(resourceCounter++), publishTime: new Date(now()).toISOString()
        },
        subscription: 'projects/dba-ops/subscriptions/dba-push'
      };
    },
    formPush(watchId, messageId = String(resourceCounter++)) {
      const w = formWatches.get(watchId);
      return { message: { attributes: { formId: w.formId, watchId, eventType: w.eventType }, messageId, publishTime: new Date(now()).toISOString() }, subscription: 'projects/dba-ops/subscriptions/dba-push' };
    },
    /** The headers Google sends on a channel call. */
    channelHeaders(id, { state = 'exists', number = 2, token } = {}) {
      const ch = channels.get(id);
      return { 'X-Goog-Channel-ID': id, 'X-Goog-Channel-Token': token ?? ch.token, 'X-Goog-Resource-State': state, 'X-Goog-Message-Number': String(number), 'X-Goog-Resource-ID': ch.resourceId, 'X-Goog-Resource-URI': ch.resourceUri, 'X-Goog-Channel-Expiration': new Date(ch.expiration).toUTCString() };
    },
    /** Answer `method` requests whose path and query match `re` with `fn(url, rawBody)` → Response or JSON value. */
    on(method, re, fn) { handlers.push({ method, re, fn: async (url, raw) => { const out = await fn(url, raw); return out instanceof Response ? out : json(out); } }); },
    throttleOnce(retryAfter = 60) { throttleNext = retryAfter; },
    requireDpopNonceOnce(nonce = 'g-nonce-1') { nextDpopNonce = nonce; },
    bumpEtag() { etagCounter++; },
    fetcher
  };
}
