/**
 * A fake OIDC issuer (STATUS B17, VX14): RS256 and ES256 keys, a discovery document and JWKS
 * served through `fetcher`, and `token(claims)` to sign whatever a test needs. One fake stands in
 * for GitHub Actions, Google ID and Pub/Sub tokens, Entra, Claude ID-JAG and Sign in with ChatGPT.
 */
import { signJwt, publicKeyJwk } from '../../packages/verify/src/jwt.js';

const RSA = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
const EC = { name: 'ECDSA', namedCurve: 'P-256' };

/**
 * @param {{ issuer: string, jwksPath?: string, alg?: 'RS256'|'ES256' }} options
 */
export async function fakeOidcIssuer({ issuer, jwksPath = '/.well-known/jwks', alg = 'RS256' }) {
  const keys = {};
  for (const [name, spec] of [['RS256', RSA], ['ES256', EC]]) {
    const pair = await crypto.subtle.generateKey(spec, true, ['sign', 'verify']);
    keys[name] = { kid: `fake-${name.toLowerCase()}-1`, privateKey: pair.privateKey, jwk: publicKeyJwk(await crypto.subtle.exportKey('jwk', pair.publicKey)) };
  }
  const jwksUri = `${issuer.replace(/\/$/, '')}${jwksPath}`;
  const jwks = () => ({ keys: Object.entries(keys).map(([a, k]) => ({ ...k.jwk, kid: k.kid, alg: a, use: 'sig' })) });
  let jtis = 0;
  return {
    issuer, jwksUri, jwks,
    /** Sign claims; iss/iat/exp/jti default sensibly and any of them can be overridden. */
    async token(claims = {}, { alg: use = alg, kid, typ = 'JWT', now = Math.floor(Date.now() / 1000), lifetime = 300 } = {}) {
      const key = keys[use];
      return signJwt({ alg: use, typ, kid: kid ?? key.kid }, { iss: issuer, iat: now, nbf: now, exp: now + lifetime, jti: `fake-${++jtis}-${crypto.randomUUID()}`, ...claims }, key.privateKey);
    },
    /** Answers discovery and JWKS requests for this issuer; null for any other URL. */
    async fetcher(url) {
      const href = String(url);
      if (href === `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`) return Response.json({ issuer, jwks_uri: jwksUri });
      if (href === jwksUri) return Response.json(jwks());
      return null;
    }
  };
}

/** Combine fake fetchers: the first that answers wins; anything unanswered is a 599 (no network). */
export function combineFetchers(...fetchers) {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body });
    for (const f of fetchers) { const r = await f(url, init); if (r) return r; }
    return new Response('no fake for this URL', { status: 599 });
  };
  fetcher.calls = calls;
  return fetcher;
}
