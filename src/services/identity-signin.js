/**
 * Vendor sign-in adapters for linked identities (task B17 VX7; B12 GH2, B15 MS3, B16 GO3).
 *
 * `POST /api/v1/identities/link { provider, redirect_uri? }` starts a sign-in at the vendor through
 * DBA's operator app (the same client as the vendor's installations, behind its flag), with a
 * one-time `state` kept on the account for ten minutes and PKCE (S256). The page the vendor sends
 * back to posts `{ state, code }` to `POST /api/v1/identities/link/finish`, from the same signed-in
 * account; DBA then reads the vendor's own proof of who signed in and links that identity.
 *
 * - GitHub: `GET /user` with the user token (`id` is the identity, `login` is display), then the
 *   token is deleted at GitHub; DBA keeps no GitHub token from a link.
 * - Microsoft: the ID token from the token endpoint (received directly over TLS, so OIDC Core
 *   §3.1.3.7 lets its issuer stand in for a signature check): `aud` is DBA's client, `iss` names the
 *   tenant `tid`, and `tid` + `oid` is the identity; `preferred_username` is display.
 * - Google: OpenID userinfo with the access token (`sub` is the identity; the email is shown only
 *   when Google says it is verified), then the token is revoked.
 *
 * The state is bound to the account that started it and taken once, so a code from someone else's
 * sign-in (a crafted callback link) can never link their vendor account to this one. Free, like
 * connecting an installation: a signed-in owner's rare account change, bounded by recent sign-in
 * and 20 identities per account. Claude and ChatGPT sign-ins wait on those vendors' registrations.
 */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { issuerName } from './issuer.js';
import { linkIdentity } from './identities.js';
import { requireAdapterEnabled } from '../providers/platform/core.js';
import githubAdapter, { GITHUB_USER_AGENT } from '../providers/platform/github.js';
import microsoftAdapter, { MS_USER_AGENT, msOperatorClientAuth, msOperatorConfigured } from '../providers/platform/microsoft.js';
import googleAdapter, { GOOGLE_USER_AGENT } from '../providers/platform/google.js';
import { mintWorkloadJwt, operatorSubject } from './workload-issuer.js';
import { LINKED_BILLING_AUDIENCE, LINKED_BILLING_ISSUER } from './claude-linked-billing.js';
import { b64u, decodeJws } from '../../packages/verify/src/jose.js';
import { MINUTE } from '../utils/time.js';

export const LINK_STATE_MS = 10 * MINUTE;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MSA_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const DBA_UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const audIncludes = (aud, expected) => aud === expected || (Array.isArray(aud) && aud.includes(expected));
const form = (body, ua) => ({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': ua }, body: new URLSearchParams(body).toString() });
const cut = (v, len = 200) => typeof v === 'string' && v ? v.slice(0, len) : undefined;
const jsonOf = res => res.json().catch(() => ({}));

async function challengeOf(verifier) {
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

const SIGNINS = {
  github: {
    adapter: githubAdapter,
    configured: env => env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET,
    authorizeUrl(env, { state, challenge, redirectUri }) {
      const url = new URL('https://github.com/login/oauth/authorize');
      url.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256', allow_signup: 'false' }).toString();
      return url.toString();
    },
    async identify(env, { code, verifier, redirectUri }) {
      const fetcher = vendorFetch(env);
      const res = await fetcher('https://github.com/login/oauth/access_token', form({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, code_verifier: verifier, redirect_uri: redirectUri }, GITHUB_USER_AGENT));
      const data = await jsonOf(res);
      assert(res.ok && data.access_token, 'identity_signin_failed', `GitHub refused the sign-in (${cut(data.error, 60) || `HTTP ${res.status}`})`, 502);
      try {
        const me = await fetcher('https://api.github.com/user', { method: 'GET', redirect: 'manual', headers: { Authorization: `Bearer ${data.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': GITHUB_USER_AGENT } });
        const user = await jsonOf(me);
        assert(me.ok && Number.isSafeInteger(user.id) && user.id > 0, 'identity_signin_failed', `GitHub /user answered HTTP ${me.status}`, 502);
        return { provider: 'github', subject: String(user.id), display: typeof user.login === 'string' ? { login: user.login } : {} };
      } finally {
        // DBA keeps no token from a link: delete it at GitHub (best effort; it expires in 8 hours anyway).
        await fetcher(`https://api.github.com/applications/${encodeURIComponent(env.GITHUB_CLIENT_ID)}/token`, {
          method: 'DELETE', redirect: 'manual',
          headers: { Authorization: `Basic ${btoa(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`)}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': GITHUB_USER_AGENT },
          body: JSON.stringify({ access_token: data.access_token })
        }).catch(() => null);
      }
    }
  },
  microsoft: {
    adapter: microsoftAdapter,
    configured: env => msOperatorConfigured(env),
    authorizeUrl(env, { state, challenge, redirectUri }) {
      const url = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
      url.search = new URLSearchParams({ client_id: env.MS_OPERATOR_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: 'openid profile email', state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' }).toString();
      return url.toString();
    },
    async identify(env, { code, verifier, redirectUri }) {
      const clientAuth = await msOperatorClientAuth(env);
      const res = await vendorFetch(env)('https://login.microsoftonline.com/common/oauth2/v2.0/token', form({ ...clientAuth, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, scope: 'openid profile email' }, MS_USER_AGENT));
      const data = await jsonOf(res);
      assert(res.ok && typeof data.id_token === 'string', 'identity_signin_failed', `Microsoft refused the sign-in (${cut(data.error, 60) || `HTTP ${res.status}`})`, 502);
      let claims;
      try { ({ payload: claims } = decodeJws(data.id_token, 16384)); } catch { claims = {}; }
      const tid = String(claims.tid || '').toLowerCase();
      const now = Math.floor(Date.now() / 1000);
      assert(claims.aud === env.MS_OPERATOR_CLIENT_ID && UUID.test(tid) && claims.iss === `https://login.microsoftonline.com/${tid}/v2.0`
        && UUID.test(String(claims.oid || '').toLowerCase()) && Number(claims.exp) > now - 300, 'identity_signin_failed', 'Microsoft\'s ID token does not name this client, a tenant and a user', 502);
      const upn = cut(claims.preferred_username, 254);
      return { provider: 'microsoft', instance: tid, subject: String(claims.oid).toLowerCase(), display: { ...(upn && upn.includes('@') ? { upn } : {}), ...(tid !== MSA_TENANT && typeof claims.email === 'string' && claims.email.includes('@') ? { email: cut(claims.email, 254) } : {}) } };
    }
  },
  google: {
    adapter: googleAdapter,
    configured: env => env.GOOGLE_OPERATOR_CLIENT_ID && env.GOOGLE_OPERATOR_CLIENT_SECRET,
    authorizeUrl(env, { state, challenge, redirectUri }) {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({ client_id: env.GOOGLE_OPERATOR_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, scope: 'openid email', state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' }).toString();
      return url.toString();
    },
    async identify(env, { code, verifier, redirectUri }) {
      const fetcher = vendorFetch(env);
      const res = await fetcher('https://oauth2.googleapis.com/token', form({ client_id: env.GOOGLE_OPERATOR_CLIENT_ID, client_secret: env.GOOGLE_OPERATOR_CLIENT_SECRET, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri }, GOOGLE_USER_AGENT));
      const data = await jsonOf(res);
      assert(res.ok && data.access_token, 'identity_signin_failed', `Google refused the sign-in (${cut(data.error, 60) || `HTTP ${res.status}`})`, 502);
      try {
        const me = await fetcher('https://openidconnect.googleapis.com/v1/userinfo', { method: 'GET', redirect: 'manual', headers: { Authorization: `Bearer ${data.access_token}`, Accept: 'application/json', 'User-Agent': GOOGLE_USER_AGENT } });
        const info = await jsonOf(me);
        assert(me.ok && /^[0-9]{1,255}$/.test(String(info.sub || '')), 'identity_signin_failed', `Google userinfo answered HTTP ${me.status}`, 502);
        return { provider: 'google', subject: String(info.sub), display: info.email_verified === true && typeof info.email === 'string' ? { email: cut(info.email, 254) } : {} };
      } finally {
        await fetcher('https://oauth2.googleapis.com/revoke', form({ token: data.access_token }, GOOGLE_USER_AGENT)).catch(() => null);
      }
    }
  },
  // Sign in with ChatGPT (task B14 OA10, todo/openai_integration.md §13.1): OIDC + PKCE + nonce
  // against auth.openai.com; checks iss, aud, nonce and email_verified; keeps no token.
  openai: {
    adapter: { flag: 'openai_signin', name: 'ChatGPT' },
    configured: env => Boolean(env.OPENAI_SIGNIN_CLIENT_ID),
    authorizeUrl(env, { state, nonce, challenge, redirectUri }) {
      const url = new URL('https://auth.openai.com/oauth/authorize');
      url.search = new URLSearchParams({ client_id: env.OPENAI_SIGNIN_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, scope: 'openid profile email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
      return url.toString();
    },
    async identify(env, { code, verifier, nonce, redirectUri }) {
      const fetcher = vendorFetch(env);
      const tokenParams = { client_id: env.OPENAI_SIGNIN_CLIENT_ID, ...(env.OPENAI_SIGNIN_CLIENT_SECRET ? { client_secret: env.OPENAI_SIGNIN_CLIENT_SECRET } : {}), grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri };
      const res = await fetcher('https://auth.openai.com/oauth/token', form(tokenParams, DBA_UA));
      const data = await jsonOf(res);
      assert(res.ok && typeof data.id_token === 'string', 'identity_signin_failed', `ChatGPT refused the sign-in (${cut(data.error, 60) || `HTTP ${res.status}`})`, 502);
      try {
        let claims;
        try { ({ payload: claims } = decodeJws(data.id_token, 16384)); } catch { claims = {}; }
        const now = Math.floor(Date.now() / 1000);
        assert(claims.iss === 'https://auth.openai.com' && audIncludes(claims.aud, env.OPENAI_SIGNIN_CLIENT_ID)
          && claims.nonce === nonce && /^[A-Za-z0-9_|-]{1,100}$/.test(String(claims.sub || ''))
          && Number(claims.exp) > now - 300, 'identity_signin_failed', 'ChatGPT\'s ID token failed issuer, audience, nonce or subject checks', 502);
        return { provider: 'openai', subject: String(claims.sub), display: claims.email_verified === true && typeof claims.email === 'string' ? { email: cut(claims.email, 254) } : {} };
      } finally {
        if (data.access_token) await fetcher('https://auth.openai.com/oauth/revoke', form({ client_id: env.OPENAI_SIGNIN_CLIENT_ID, ...(env.OPENAI_SIGNIN_CLIENT_SECRET ? { client_secret: env.OPENAI_SIGNIN_CLIENT_SECRET } : {}), token: data.access_token }, DBA_UA)).catch(() => null);
      }
    }
  },
  // Claude sign-in (task B13 AN10): OIDC + PKCE + nonce with WIF client assertion
  // (dba:operator:anthropic); checks iss, aud, nonce and email_verified; keeps no token.
  anthropic: {
    adapter: { flag: 'anthropic_signin', name: 'Claude' },
    configured: env => Boolean(env.ANTHROPIC_OAUTH_CLIENT_ID && env.DBA_WORKLOAD_KEYS),
    authorizeUrl(env, { state, nonce, challenge, redirectUri }) {
      const url = new URL('https://identity.anthropic.com/oauth/authorize');
      url.search = new URLSearchParams({ client_id: env.ANTHROPIC_OAUTH_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, scope: 'openid profile email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
      return url.toString();
    },
    async identify(env, { code, verifier, nonce, redirectUri }) {
      const fetcher = vendorFetch(env);
      const assertion = await mintWorkloadJwt(env, { sub: operatorSubject('anthropic'), aud: LINKED_BILLING_AUDIENCE, alg: 'ES256' });
      const res = await fetcher('https://identity.anthropic.com/oauth/token', form({
        client_id: env.ANTHROPIC_OAUTH_CLIENT_ID, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: assertion,
        grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri
      }, DBA_UA));
      const data = await jsonOf(res);
      assert(res.ok && typeof data.id_token === 'string', 'identity_signin_failed', `Claude refused the sign-in (${cut(data.error, 60) || `HTTP ${res.status}`})`, 502);
      try {
        let claims;
        try { ({ payload: claims } = decodeJws(data.id_token, 16384)); } catch { claims = {}; }
        const now = Math.floor(Date.now() / 1000);
        assert(claims.iss === LINKED_BILLING_ISSUER && audIncludes(claims.aud, env.ANTHROPIC_OAUTH_CLIENT_ID)
          && claims.nonce === nonce && /^[A-Za-z0-9_-]{1,100}$/.test(String(claims.sub || ''))
          && Number(claims.exp) > now - 300, 'identity_signin_failed', 'Claude\'s ID token failed issuer, audience, nonce or subject checks', 502);
        return { provider: 'anthropic', subject: String(claims.sub), display: claims.email_verified === true && typeof claims.email === 'string' ? { email: cut(claims.email, 254) } : {} };
      } finally {
        if (data.access_token) {
          const revokeAssertion = await mintWorkloadJwt(env, { sub: operatorSubject('anthropic'), aud: LINKED_BILLING_AUDIENCE, alg: 'ES256' }).catch(() => null);
          if (revokeAssertion) await fetcher('https://identity.anthropic.com/oauth/revoke', form({ client_id: env.ANTHROPIC_OAUTH_CLIENT_ID, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: revokeAssertion, token: data.access_token }, DBA_UA)).catch(() => null);
        }
      }
    }
  }
};

function signinFor(provider, env) {
  const signin = SIGNINS[provider];
  assert(signin, 'invalid_provider', `provider must be one of ${Object.keys(SIGNINS).join(', ')}`);
  requireAdapterEnabled(signin.adapter, env);
  assert(signin.configured(env), 'provider_not_configured', `${signin.adapter.name} sign-in is not configured`, 503);
  return signin;
}

/** The page the vendor returns to: one on DBA's own origin (default the dashboard). */
function redirectUriFor(env, requested) {
  const origin = issuerName(env);
  if (requested === undefined) return `${origin}/app.html`;
  let url = null;
  try { url = new URL(String(requested)); } catch { /* refused below */ }
  assert(url && url.origin === new URL(origin).origin && !url.hash && String(requested).length <= 512, 'invalid_redirect_uri', 'redirect_uri must be a page on this DBA origin, without a fragment');
  return url.toString();
}

/** `POST /api/v1/identities/link`: start a vendor sign-in that will link its identity. */
export async function startIdentityLink(request, env, auth) {
  requireRecentSignIn(auth, 'link a vendor account');
  const body = await readJson(request, 2048);
  const signin = signinFor(body.provider, env);
  const redirectUri = redirectUriFor(env, body.redirect_uri);
  const state = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const expires_at = Date.now() + LINK_STATE_MS;
  await rpc(env.ACCOUNTS, auth.account, 'identity-link-start', { state, record: { provider: body.provider, verifier, nonce, redirect_uri: redirectUri, expires_at } });
  return { provider: body.provider, state, expires_at, redirect_uri: redirectUri, authorize_url: signin.authorizeUrl(env, { state, nonce, challenge: await challengeOf(verifier), redirectUri }) };
}

/** `POST /api/v1/identities/link/finish { state, code }`: read the vendor's proof and link it. */
export async function finishIdentityLink(request, env, auth) {
  requireRecentSignIn(auth, 'link a vendor account');
  const body = await readJson(request, 8192);
  assert(typeof body.state === 'string' && /^[A-Za-z0-9_-]{32}$/.test(body.state), 'invalid_state', 'state is the value the link was started with', 400);
  assert(typeof body.code === 'string' && body.code.length >= 4 && body.code.length <= 2048, 'invalid_request', 'code is the vendor\'s authorization code');
  const started = await rpc(env.ACCOUNTS, auth.account, 'identity-link-take', { state: body.state });
  const signin = signinFor(started.provider, env);
  const identity = await signin.identify(env, { code: body.code, verifier: started.verifier, nonce: started.nonce, redirectUri: started.redirect_uri });
  return linkIdentity(env, auth.account, identity);
}
