// STATUS B17 VX14: disposable CIMD client keys, never an actual vendor credential.
import { signJwt, publicKeyJwk } from '../../packages/verify/src/jwt.js';

/** Make an RS256 client assertion signer and its public, same-host JWKS document. */
export async function fakeClientAssertion(clientId) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const kid = `fake-client-${crypto.randomUUID()}`;
  const jwk = publicKeyJwk(await crypto.subtle.exportKey('jwk', pair.publicKey));
  return {
    jwksUri: new URL('/oauth/jwks.json', clientId).href,
    jwks: () => ({ keys: [{ ...jwk, kid, alg: 'RS256', use: 'sig' }] }),
    async sign(audience) {
      const now = Math.floor(Date.now() / 1000);
      return signJwt({ alg: 'RS256', typ: 'JWT', kid }, { iss: clientId, sub: clientId, aud: audience, iat: now, exp: now + 300, jti: crypto.randomUUID() }, pair.privateKey);
    }
  };
}
