/**
 * Reusable in-process fake of Entra v2.0 OAuth + Microsoft Graph `/v1.0` (STATUS B17 VX14, B15 MS1).
 * No test talks to login.microsoftonline.com or graph.microsoft.com.
 */
import { b64u } from '../../packages/verify/src/jose.js';
import { verifyJwt } from '../../packages/verify/src/jwt.js';

export function createFakeGraph({
  clientId = 'ms-operator-client-id',
  clientSecret = 'ms-operator-client-secret',
  // Optional keyless FIC verifier: `{ jwks: async () => ..., issuer: 'https://.../workload' }`.
  fic = null,
  now = () => Date.now(),
  // Called as Graph does before answering a subscription create: (notificationUrl, token) → echoed text.
  validate = null
} = {}) {
  const subscriptions = new Map();
  let subCounter = 1;
  const codes = new Map();
  const refreshTokens = new Map();
  const accessTokens = new Map();
  const requests = [];
  const handlers = [];
  let throttleNext = null;
  let etagCounter = 1;

  const tok = prefix => `${prefix}_${b64u(crypto.getRandomValues(new Uint8Array(16)))}`;
  const json = (data, status = 200, headers = {}) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });

  function addCode(code, {
    user = { id: 'oid-alice-1', userPrincipalName: 'alice@contoso.example', displayName: 'Alice' },
    tid = '11111111-2222-3333-4444-555555555555',
    scopes = ['Mail.Send', 'Mail.Read', 'Calendars.ReadWrite', 'Files.ReadWrite', 'Sites.Read.All', 'ChannelMessage.Send', 'Tasks.ReadWrite', 'GroupMember.Read.All']
  } = {}) {
    codes.set(code, { user, tid, scopes });
  }

  async function fetcher(url, init = {}) {
    const u = new URL(String(url));
    if (u.hostname !== 'login.microsoftonline.com' && u.hostname !== 'graph.microsoft.com') return null;
    const method = (init.method || 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    const rawBody = typeof init.body === 'string' ? init.body : '';
    requests.push({ method, url: u.toString(), headers, rawBody });

    if (u.hostname === 'login.microsoftonline.com' && u.pathname.endsWith('/oauth2/v2.0/token') && method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(rawBody).entries());
      if (form.client_id !== clientId) {
        return json({ error: 'invalid_client', error_description: 'Bad client id' }, 401);
      }
      if (form.client_assertion) {
        if (form.client_assertion_type !== 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' || !fic) {
          return json({ error: 'invalid_client', error_description: 'FIC assertion not accepted' }, 401);
        }
        try {
          const jwks = typeof fic.jwks === 'function' ? await fic.jwks() : fic.jwks;
          const verified = await verifyJwt(form.client_assertion, jwks, {
            algs: ['RS256'],
            issuer: fic.issuer,
            audience: 'api://AzureADTokenExchange',
            now: Math.floor(now() / 1000),
            maxLifetime: 600
          });
          if (verified.payload.sub !== 'dba:operator:microsoft') throw new Error('unexpected sub');
        } catch (err) {
          return json({ error: 'invalid_client', error_description: `Bad FIC assertion: ${err.message}` }, 401);
        }
      } else if (form.client_secret !== clientSecret) {
        return json({ error: 'invalid_client', error_description: 'Bad client credentials' }, 401);
      }
      if (form.grant_type === 'authorization_code') {
        const entry = codes.get(form.code);
        if (!entry) return json({ error: 'invalid_grant', error_description: 'Invalid authorization code' }, 400);
        codes.delete(form.code);
        const access_token = tok('msa');
        const refresh_token = tok('msr');
        const scopeStr = entry.scopes.join(' ');
        accessTokens.set(access_token, { ...entry, scopes: new Set(entry.scopes.map(s => s.toLowerCase())), expires_at: now() + 3600_000 });
        refreshTokens.set(refresh_token, entry);
        // An unsigned ID token: DBA reads it as received over TLS from the token endpoint (OIDC Core §3.1.3.7).
        const t = Math.floor(now() / 1000);
        const id_token = [{ alg: 'RS256', typ: 'JWT' }, { aud: clientId, iss: `https://login.microsoftonline.com/${entry.tid}/v2.0`, tid: entry.tid, oid: entry.user.id, preferred_username: entry.user.userPrincipalName, ...(entry.user.mail ? { email: entry.user.mail } : {}), iat: t, exp: t + 3600 }]
          .map(p => b64u(new TextEncoder().encode(JSON.stringify(p)))).join('.') + '.c2ln';
        return json({ access_token, refresh_token, token_type: 'Bearer', expires_in: 3600, scope: scopeStr, tid: entry.tid, id_token });
      }
      if (form.grant_type === 'refresh_token') {
        const entry = refreshTokens.get(form.refresh_token);
        if (!entry) return json({ error: 'invalid_grant', error_description: 'Refresh token revoked or unknown' }, 400);
        const requested = String(form.scope || '').split(/\s+/).filter(s => s && s !== 'offline_access');
        const allowed = new Set(entry.scopes.map(s => s.toLowerCase()));
        for (const s of requested) {
          if (!allowed.has(s.toLowerCase())) return json({ error: 'invalid_scope', error_description: `Unconsented scope ${s}` }, 400);
        }
        const effective = requested.length ? requested : entry.scopes;
        refreshTokens.delete(form.refresh_token);
        const access_token = tok('msa');
        const refresh_token = tok('msr');
        accessTokens.set(access_token, { ...entry, scopes: new Set(effective.map(s => s.toLowerCase())), expires_at: now() + 3600_000 });
        refreshTokens.set(refresh_token, entry);
        return json({ access_token, refresh_token, token_type: 'Bearer', expires_in: 3600, scope: effective.join(' '), tid: entry.tid });
      }
    }

    if (throttleNext) {
      const t = throttleNext; throttleNext = null;
      return json({ error: { code: 'TooManyRequests', message: 'Throttled' } }, 429, { 'Retry-After': String(t) });
    }

    const bearer = (headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const rec = accessTokens.get(bearer);
    if (!rec || rec.expires_at <= now()) return json({ error: { code: 'InvalidAuthenticationToken', message: 'Bad token' } }, 401);

    // Responses a test registered with on(): the first whose method and path+query match.
    for (const h of handlers) {
      if (h.method === method && h.re.test(`${u.pathname}${u.search}`)) return h.fn(u, rawBody);
    }

    // Change-notification subscriptions (MS4): create (after the validation echo), extend, delete.
    const subMatch = /^\/v1\.0\/subscriptions(?:\/([^/]+))?$/.exec(u.pathname);
    if (subMatch) {
      const body = rawBody ? JSON.parse(rawBody) : {};
      if (!subMatch[1] && method === 'POST') {
        // Graph checks an Event Grid partner topic's authorization in Azure, not by an echo.
        if (validate && !String(body.notificationUrl).startsWith('EventGrid:')) {
          const token = `vt-${subCounter}`;
          if (await validate(body.notificationUrl, token) !== token) return json({ error: { code: 'InvalidRequest', message: 'Subscription validation request failed' } }, 400);
        }
        const id = `sub-${subCounter++}`;
        subscriptions.set(id, { ...body, id, scopes: [...rec.scopes] });
        return json({ id, resource: body.resource, changeType: body.changeType, expirationDateTime: body.expirationDateTime, clientState: body.clientState }, 201);
      }
      const sub = subscriptions.get(decodeURIComponent(subMatch[1] || ''));
      if (!sub) return json({ error: { code: 'ResourceNotFound', message: 'Subscription not found' } }, 404);
      if (method === 'PATCH') { sub.expirationDateTime = body.expirationDateTime; return json({ id: sub.id, expirationDateTime: sub.expirationDateTime }); }
      if (method === 'DELETE') { subscriptions.delete(sub.id); return new Response(null, { status: 204 }); }
    }

    if (u.pathname === '/v1.0/me' && method === 'GET') {
      return json({ ...rec.user, tenantId: rec.tid });
    }
    if (method === 'GET') {
      const etag = `"graph-etag-${etagCounter}"`;
      if (headers['if-none-match'] === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return json({ value: [{ id: 'item-1', path: u.pathname }], scopes: [...rec.scopes] }, 200, { ETag: etag });
    }
    let body = null;
    try { body = rawBody ? JSON.parse(rawBody) : null; } catch { /* raw */ }
    return json({ ok: true, path: u.pathname, method, scopes: [...rec.scopes], received: body }, method === 'POST' ? 201 : 200);
  }

  return {
    clientId, clientSecret, requests, accessTokens, refreshTokens,
    addCode, subscriptions,
    /** A notification body as Graph posts it for one subscription. */
    notification(id, { changeType = 'created', resourceId = 'AAMk-1', clientState } = {}) {
      const sub = subscriptions.get(id);
      return { value: [{ subscriptionId: id, clientState: clientState ?? sub.clientState, changeType, resource: `${sub.resource}/${resourceId}`, resourceData: { id: resourceId, '@odata.type': '#Microsoft.Graph.Message' }, tenantId: '11111111-2222-3333-4444-555555555555', subscriptionExpirationDateTime: sub.expirationDateTime }] };
    },
    lifecycle(id, lifecycleEvent) {
      const sub = subscriptions.get(id);
      return { value: [{ subscriptionId: id, clientState: sub.clientState, lifecycleEvent, subscriptionExpirationDateTime: sub.expirationDateTime }] };
    },
    /** Answer `method` requests whose path and query match `re` with `fn(url, rawBody)` → Response or JSON value. */
    on(method, re, fn) { handlers.push({ method, re, fn: async (url, raw) => { const out = await fn(url, raw); return out instanceof Response ? out : json(out); } }); },
    throttleOnce(retryAfter = 60) { throttleNext = retryAfter; },
    bumpEtag() { etagCounter++; },
    fetcher
  };
}
