// Firebase Identity Platform OIDC provider sample (STATUS B17 GO11, todo/google_integration.md §15.4).
//
// Shows what Firebase Identity Platform's OIDC code flow does against devicebasedauth.org:
//   1. The app owner registers a confidential client with the `firebase` preset on the Clients page
//      (redirect `https://<project-id>.firebaseapp.com/__/auth/handler`).
//   2. Firebase discovers /.well-known/openid-configuration and sends the user to /oauth/authorize
//      with scope=openid profile.
//   3. Firebase's backend exchanges the code at /oauth/token with client_secret_post (with or without
//      PKCE), verifies the ES256 id_token against /.well-known/jwks.json, and may read /oauth/userinfo.
import assert from 'node:assert/strict';
import { decodeJws, verifyJws, sha256b64u } from '../../packages/verify/src/index.js';

const origin = process.env.DBA_ORIGIN || 'http://localhost:8787';
const owner = `firebase-owner-${crypto.randomUUID().slice(0, 8)}`;
const user = `firebase-user-${crypto.randomUUID().slice(0, 8)}`;
const redirect = 'https://sample-project.firebaseapp.com/__/auth/handler';

async function api(method, path, body, as = owner) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { Authorization: `LocalDev ${as}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  assert.ok(response.ok, `${method} ${path} -> ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

// 1. Discover OIDC metadata and JWKS (what Firebase fetches from the Issuer URL).
const discovery = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
assert.equal(discovery.issuer, origin);
assert.ok(discovery.id_token_signing_alg_values_supported.includes('ES256'));
assert.ok(discovery.token_endpoint_auth_methods_supported.includes('client_secret_post'));
const jwks = await (await fetch(discovery.jwks_uri)).json();

// 2. Fund the app owner (who pays 15 µ$ per sign-in) and register the Firebase OIDC client.
await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 100_000 }, owner);
const client = await api('POST', '/api/v1/oauth-clients', {
  name: 'Sample Firebase App',
  preset: 'firebase',
  redirect_uris: [redirect]
}, owner);
assert.equal(client.preset, 'firebase');

// 3. User approves OIDC sign-in (confidential code flow, no PKCE, as Firebase runs it).
const nonce = `fb-${crypto.randomUUID()}`;
const consent = await api('POST', '/oauth/authorize', {
  client_id: client.client_id,
  redirect_uri: redirect,
  response_type: 'code',
  scope: 'openid profile',
  state: 'firebase-state',
  nonce,
  approve: true
}, user);
const returned = new URL(consent.redirect);
assert.equal(returned.origin + returned.pathname, redirect);
const code = returned.searchParams.get('code');
assert.ok(code && code.startsWith('dbac_'));

// 4. Wrong secret is refused before the code is consumed.
const wrong = await fetch(discovery.token_endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    client_id: client.client_id,
    client_secret: 'dbacs_not_the_secret'
  })
});
assert.equal(wrong.status, 401);

// 5. Firebase exchanges the code with client_secret_post and verifies the signed id_token.
const tokens = await (await fetch(discovery.token_endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    client_id: client.client_id,
    client_secret: client.client_secret
  })
})).json();
assert.ok(tokens.id_token, JSON.stringify(tokens));
const { header } = decodeJws(tokens.id_token);
const key = jwks.keys.find(k => k.kid === header.kid);
assert.ok(key, `missing signing key ${header.kid}`);
const verified = await verifyJws(tokens.id_token, key);
assert.equal(verified.payload.iss, discovery.issuer);
assert.equal(verified.payload.sub, user);
assert.equal(verified.payload.aud, client.client_id);
assert.equal(verified.payload.nonce, nonce);

// 6. UserInfo returns the same subject.
const userinfo = await (await fetch(discovery.userinfo_endpoint, {
  headers: { Authorization: `Bearer ${tokens.access_token}` }
})).json();
assert.equal(userinfo.sub, user);

// 7. Confidential OIDC with PKCE S256 also works when a client sends code_challenge.
const verifier = `pkce-${crypto.randomUUID()}-${crypto.randomUUID()}`;
const pkceConsent = await api('POST', '/oauth/authorize', {
  client_id: client.client_id,
  redirect_uri: redirect,
  response_type: 'code',
  scope: 'openid',
  code_challenge: await sha256b64u(verifier),
  code_challenge_method: 'S256',
  approve: true
}, user);
const pkceTokens = await (await fetch(discovery.token_endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code: new URL(pkceConsent.redirect).searchParams.get('code'),
    redirect_uri: redirect,
    client_id: client.client_id,
    client_secret: client.client_secret,
    code_verifier: verifier
  })
})).json();
assert.ok(pkceTokens.id_token, JSON.stringify(pkceTokens));

console.log('ok firebase oidc code flow, jwks verification and userinfo');
