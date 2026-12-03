/**
 * Reusable in-process fake of GitHub's App, OAuth, REST, GraphQL and webhook surfaces
 * (STATUS B17 VX14, todo/github_integration.md §14). No test talks to github.com.
 *
 * Verifies real RS256 App JWTs, issues repository- and permission-narrowed installation tokens,
 * honours `DELETE /installation/token` immediately, enforces `User-Agent`, simulates rate limits
 * (`Retry-After`, 429) and conditional `ETag` / `304 Not Modified`, supports OAuth code exchange
 * and refresh rotation, and signs webhooks with HMAC-SHA256 (`X-Hub-Signature-256`).
 */
import { decodeJws, b64u, unb64u } from '../../packages/verify/src/jose.js';

const encoder = new TextEncoder();

/** Generate a disposable RS256 keypair (PEM PKCS#8 + public JWK) for a test GitHub App. */
export async function generateAppKey() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = btoa(String.fromCharCode(...pkcs8)).match(/.{1,64}/g).join('\n');
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { pem, publicJwk, publicKey: pair.publicKey, privateKey: pair.privateKey };
}

/** Sign a GitHub webhook body with HMAC-SHA256 (`sha256=<hex>`). */
export async function signGithubWebhook(secret, body) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return `sha256=${[...sig].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Create a stateful in-process fake GitHub server for unit and integration tests.
 * Pass `fake.fetcher` to `env.PROVIDER_FETCH`.
 */
export async function createFakeGithub({
  appId = '987654',
  clientId = 'Iv1.testclientid',
  clientSecret = 'test-github-client-secret',
  webhookSecret = 'test-github-webhook-secret',
  now = () => Date.now()
} = {}) {
  const appKey = await generateAppKey();
  const installations = new Map(); // id -> { id, account: { id, login, type }, permissions, repositories: [{ id, full_name, private, owner_id }], suspended }
  const oauthCodes = new Map(); // code -> { user: { id, login }, installation_ids: [...] }
  const userTokens = new Map(); // access_token -> { user, installation_ids, refresh_token, expires_at }
  const refreshTokens = new Map(); // refresh_token -> { user, installation_ids }
  const installTokens = new Map(); // token -> { installation_id, repository_ids, permissions, expires_at, revoked }
  const revokedTokens = new Set();
  const requests = [];
  let throttleNext = null; // { status: 429, retryAfter: 60 } or null
  let etagCounter = 1;
  const handlers = []; // registered with on(): checked after the token and repository checks
  // Organisations by login: members (id → { login, role }) and teams (slug → { id, slug, name, members: Set(id) }).
  const orgs = new Map();
  const org = login => {
    if (!orgs.has(login)) orgs.set(login, { members: new Map(), teams: new Map() });
    return orgs.get(login);
  };

  function addInstallation({ id = 1001, account = { id: 5001, login: 'acme', type: 'Organization' }, permissions = { metadata: 'read', contents: 'write', issues: 'write', pull_requests: 'write', checks: 'write', statuses: 'write', deployments: 'write', actions: 'write', pages: 'write', members: 'read' }, repositories = [], suspended = false }) {
    installations.set(String(id), { id: Number(id), account, permissions, repositories, suspended });
  }

  function addOAuthCode(code, { user = { id: 42, login: 'alice-gh' }, installation_ids = [1001] } = {}) {
    oauthCodes.set(code, { user, installation_ids: installation_ids.map(String) });
  }

  async function verifyAppJwt(authHeader) {
    if (!authHeader?.startsWith('Bearer ')) return false;
    const jwt = authHeader.slice(7).trim();
    try {
      const { header, payload } = decodeJws(jwt);
      if (header.alg !== 'RS256' || String(payload.iss) !== String(appId)) return false;
      const nowSec = Math.floor(now() / 1000);
      if (payload.exp <= nowSec || payload.iat > nowSec + 60) return false;
      const parts = jwt.split('.');
      if (parts.length !== 3) return false;
      return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', appKey.publicKey, unb64u(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`));
    } catch { return false; }
  }

  function json(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json', 'X-RateLimit-Remaining': '4999', 'X-RateLimit-Reset': String(Math.floor(now() / 1000) + 3600), ...extraHeaders }
    });
  }

  function nextToken(prefix) {
    return `${prefix}_${b64u(crypto.getRandomValues(new Uint8Array(18)))}`;
  }

  async function fetcher(url, init = {}) {
    const u = new URL(String(url));
    if (u.hostname !== 'api.github.com' && u.hostname !== 'github.com' && u.hostname !== 'uploads.github.com') return null;
    const method = (init.method || 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    const rawBody = typeof init.body === 'string' ? init.body : '';
    let body = null;
    try { if (rawBody) body = JSON.parse(rawBody); } catch { /* form or raw */ }
    requests.push({ method, url: u.toString(), headers, body, rawBody });

    // OAuth token exchange & refresh on github.com
    if (u.hostname === 'github.com' && u.pathname === '/login/oauth/access_token' && method === 'POST') {
      const params = body ?? Object.fromEntries(new URLSearchParams(rawBody).entries());
      if (params.client_id !== clientId || params.client_secret !== clientSecret) {
        return json({ error: 'incorrect_client_credentials', error_description: 'Bad client credentials' }, 401);
      }
      if (params.grant_type === 'refresh_token' || params.refresh_token) {
        const entry = refreshTokens.get(params.refresh_token);
        if (!entry) return json({ error: 'bad_refresh_token', error_description: 'Invalid refresh token' }, 400);
        refreshTokens.delete(params.refresh_token);
        const access_token = nextToken('ghu');
        const refresh_token = nextToken('ghr');
        userTokens.set(access_token, { ...entry, refresh_token, expires_at: now() + 8 * 3600_000 });
        refreshTokens.set(refresh_token, entry);
        return json({ access_token, token_type: 'bearer', expires_in: 28800, refresh_token, refresh_token_expires_in: 15897600 });
      }
      const codeEntry = oauthCodes.get(params.code);
      if (!codeEntry) return json({ error: 'bad_verification_code', error_description: 'Invalid code' }, 400);
      oauthCodes.delete(params.code);
      const access_token = nextToken('ghu');
      const refresh_token = nextToken('ghr');
      userTokens.set(access_token, { ...codeEntry, refresh_token, expires_at: now() + 8 * 3600_000 });
      refreshTokens.set(refresh_token, codeEntry);
      return json({ access_token, token_type: 'bearer', expires_in: 28800, refresh_token, refresh_token_expires_in: 15897600 });
    }

    // Require identifying User-Agent on api.github.com (GH §5.3)
    if (!headers['user-agent'] || !headers['user-agent'].includes('devicebasedauth')) {
      return json({ message: 'Request forbidden: User-Agent required' }, 403);
    }

    if (throttleNext) {
      const t = throttleNext;
      throttleNext = null;
      return json({ message: 'API rate limit exceeded' }, t.status || 429, { 'Retry-After': String(t.retryAfter ?? 60), 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(Math.floor(now() / 1000) + (t.retryAfter ?? 60)) });
    }

    const auth = headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : auth.startsWith('token ') ? auth.slice(6).trim() : '';

    // Delete a user token with the OAuth client's own Basic credentials (identity links keep none).
    if (u.pathname === `/applications/${clientId}/token` && method === 'DELETE') {
      if (auth !== `Basic ${btoa(`${clientId}:${clientSecret}`)}`) return json({ message: 'Bad credentials' }, 401);
      if (!userTokens.delete(body?.access_token)) return json({ message: 'Not Found' }, 404);
      revokedTokens.add(body.access_token);
      return new Response(null, { status: 204 });
    }

    // Mint narrowed installation token (requires App JWT)
    const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(u.pathname);
    if (tokenMatch && method === 'POST') {
      if (!await verifyAppJwt(auth)) return json({ message: 'Bad App JWT' }, 401);
      const inst = installations.get(tokenMatch[1]);
      if (!inst) return json({ message: 'Not Found' }, 404);
      if (inst.suspended) return json({ message: 'This installation has been suspended' }, 403);
      const requestedPerms = body?.permissions || inst.permissions;
      for (const [k, v] of Object.entries(requestedPerms)) {
        const granted = inst.permissions[k];
        if (!granted || (v === 'write' && granted !== 'write')) {
          return json({ message: `The permissions requested are not granted to this installation (${k}:${v})` }, 422);
        }
      }
      const allowedIds = new Set(inst.repositories.map(r => Number(r.id)));
      const repoIds = Array.isArray(body?.repository_ids) ? body.repository_ids.map(Number) : [...allowedIds];
      if (!repoIds.every(id => allowedIds.has(id))) {
        return json({ message: 'Requested repository_ids are not accessible by this installation' }, 422);
      }
      const tok = nextToken('ghs');
      const expMs = now() + 3600_000;
      installTokens.set(tok, { installation_id: String(inst.id), repository_ids: repoIds, permissions: requestedPerms, expires_at: expMs, revoked: false });
      return json({
        token: tok,
        expires_at: new Date(expMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        permissions: requestedPerms,
        repositories: inst.repositories.filter(r => repoIds.includes(Number(r.id)))
      }, 201);
    }

    // Read one installation (App JWT): the reconcile checks whose it is and its current login.
    const instMatch = /^\/app\/installations\/(\d+)$/.exec(u.pathname);
    if (instMatch && method === 'GET') {
      if (!await verifyAppJwt(auth)) return json({ message: 'Bad App JWT' }, 401);
      const inst = installations.get(instMatch[1]);
      return inst ? json(inst) : json({ message: 'Not Found' }, 404);
    }

    // Revoke installation token
    if (u.pathname === '/installation/token' && method === 'DELETE') {
      const record = installTokens.get(bearer);
      if (!record || record.revoked) return json({ message: 'Bad credentials' }, 401);
      record.revoked = true;
      revokedTokens.add(bearer);
      return new Response(null, { status: 204 });
    }

    // User-token endpoints (/user, /user/installations, /gists)
    const utok = userTokens.get(bearer);
    if (utok) {
      if (utok.expires_at <= now()) return json({ message: 'Token expired' }, 401);
      if (u.pathname === '/user' && method === 'GET') return json(utok.user);
      if (u.pathname === '/user/installations' && method === 'GET') {
        const list = utok.installation_ids.map(id => installations.get(id)).filter(Boolean);
        return json({ total_count: list.length, installations: list });
      }
      const instRepos = /^\/user\/installations\/(\d+)\/repositories$/.exec(u.pathname);
      if (instRepos && method === 'GET') {
        if (!utok.installation_ids.includes(instRepos[1])) return json({ message: 'Not Found' }, 404);
        const inst = installations.get(instRepos[1]);
        return json({ total_count: inst.repositories.length, repositories: inst.repositories });
      }
      if (u.pathname === '/gists' && method === 'POST') {
        return json({ id: 'gist_fake_1', html_url: 'https://gist.github.com/alice-gh/gist_fake_1', description: body?.description || '', owner: utok.user }, 201);
      }
      if (u.pathname.startsWith('/gists/') && method === 'GET') {
        for (const h of handlers) if (h.method === method && h.re.test(`${u.pathname}${u.search}`)) return h.fn(u, headers, utok);
        return json({ message: 'Not Found' }, 404);
      }
    }

    // Installation-token API endpoints
    const itok = installTokens.get(bearer);
    if (!itok || itok.revoked || itok.expires_at <= now()) {
      return json({ message: 'Bad credentials' }, 401);
    }
    const inst = installations.get(itok.installation_id);
    if (!inst || inst.suspended) return json({ message: 'Installation unavailable' }, 403);

    // Organisation members and teams (installation token with members permission), 100 per page.
    const orgPath = /^\/orgs\/([^/]+)\/(members|teams)(?:\/([^/]+)(\/members)?)?$/.exec(u.pathname);
    if (orgPath && method === 'GET') {
      const login = decodeURIComponent(orgPath[1]);
      if (login !== inst.account.login || !orgs.has(login)) return json({ message: 'Not Found' }, 404);
      if (!itok.permissions?.members) return json({ message: 'Resource not accessible by integration' }, 403);
      const o = orgs.get(login);
      const user = id => ({ id: Number(id), login: o.members.get(id)?.login ?? `user${id}`, type: 'User' });
      let rows;
      if (orgPath[2] === 'members' && !orgPath[3]) {
        const role = u.searchParams.get('role') || 'all';
        rows = [...o.members.entries()].filter(([, m]) => role === 'all' || m.role === role).map(([id]) => user(id));
      } else if (orgPath[2] === 'teams' && !orgPath[3]) {
        rows = [...o.teams.values()].map(t => ({ id: t.id, slug: t.slug, name: t.name }));
      } else if (orgPath[2] === 'teams') {
        const team = o.teams.get(decodeURIComponent(orgPath[3]));
        if (!team) return json({ message: 'Not Found' }, 404);
        if (!orgPath[4]) return json({ id: team.id, slug: team.slug, name: team.name });
        rows = [...team.members].map(user);
      } else return json({ message: 'Not Found' }, 404);
      const per = Math.min(Number(u.searchParams.get('per_page')) || 30, 100);
      const page = Math.max(Number(u.searchParams.get('page')) || 1, 1);
      const out = rows.slice((page - 1) * per, page * per);
      const next = new URL(u); next.searchParams.set('page', String(page + 1));
      return json(out, 200, page * per < rows.length ? { Link: `<${next}>; rel="next"` } : {});
    }

    // GraphQL
    if (u.pathname === '/graphql' && method === 'POST') {
      return json({ data: { ok: true, query_seen: String(body?.query || '').slice(0, 80) } });
    }

    // Repository lookup by numeric id or owner/repo
    let repo = null;
    const byId = /^\/repositories\/(\d+)(\/.*)?$/.exec(u.pathname);
    const byName = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(u.pathname);
    let subpath = '';
    if (byId) {
      repo = inst.repositories.find(r => String(r.id) === byId[1]);
      subpath = byId[2] || '';
    } else if (byName) {
      repo = inst.repositories.find(r => r.full_name.toLowerCase() === byName[1].toLowerCase());
      subpath = byName[2] || '';
    }
    if (!repo || !itok.repository_ids.includes(Number(repo.id)) || subpath.includes('missing')) {
      return json({ message: 'Not Found', documentation_url: 'https://docs.github.com/rest' }, 404);
    }

    for (const h of handlers) {
      if (h.method === method && h.re.test(`${u.pathname}${u.search}`)) return h.fn(u, headers, itok);
    }

    // ETag support on GET /contents/... or repo metadata
    if (method === 'GET') {
      const etag = `"fake-etag-${repo.id}-${etagCounter}"`;
      if (headers['if-none-match'] === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag, 'X-RateLimit-Remaining': '4999' } });
      }
      return json({ id: repo.id, full_name: repo.full_name, path: subpath, ref: u.searchParams.get('ref') || 'main', content: btoa('hello from fake github') }, 200, { ETag: etag });
    }

    return json({ ok: true, method, repo_id: repo.id, subpath, received: body }, method === 'POST' ? 201 : 200);
  }

  return {
    appId, clientId, clientSecret, webhookSecret,
    appPrivateKeyPem: appKey.pem,
    installations, installTokens, revokedTokens, requests,
    addInstallation, addOAuthCode, orgs,
    /** Organisation `login` gains (or changes) member `id`; role `admin` for an owner. */
    addOrgMember(login, id, role = 'member') { org(login).members.set(String(id), { login: `user${id}`, role }); },
    removeOrgMember(login, id) { const o = org(login); o.members.delete(String(id)); for (const t of o.teams.values()) t.members.delete(String(id)); },
    addTeam(login, { id, slug, name = slug }) { org(login).teams.set(slug, { id: Number(id), slug, name, members: new Set() }); },
    addTeamMember(login, slug, id) { org(login).teams.get(slug).members.add(String(id)); },
    renameTeam(login, slug, to) { const o = org(login); const t = o.teams.get(slug); o.teams.delete(slug); t.slug = to; o.teams.set(to, t); },
    deleteTeam(login, slug) { org(login).teams.delete(slug); },
    throttleOnce(retryAfter = 60, status = 429) { throttleNext = { retryAfter, status }; },
    bumpEtag() { etagCounter++; },
    /** Answer `method` repository requests matching `re` with `fn(url, headers, token)` → Response or JSON value. */
    on(method, re, fn) { handlers.push({ method, re, fn: async (...a) => { const out = await fn(...a); return out instanceof Response ? out : json(out); } }); },
    signWebhook: body => signGithubWebhook(webhookSecret, body),
    fetcher
  };
}
