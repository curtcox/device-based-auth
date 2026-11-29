import { describe, it, expect } from 'vitest';
import { verifyJwt, signJwt, importAlgJwk } from './jwt.js';
import { fakeOidcIssuer } from '../../../test-utils/fakes/oidc-issuer.js';

const now = Math.floor(Date.now() / 1000);

describe('verifyJwt', async () => {
  const idp = await fakeOidcIssuer({ issuer: 'https://idp.test' });
  const opts = { issuer: 'https://idp.test', audience: 'https://devicebasedauth.org' };
  it('accepts RS256 and ES256 tokens from the JWKS', async () => {
    for (const alg of ['RS256', 'ES256']) {
      const { payload } = await verifyJwt(await idp.token({ aud: opts.audience, sub: 'x' }, { alg }), idp.jwks(), opts);
      expect(payload.sub).toBe('x');
    }
  });
  it('accepts an audience listed in an array', async () => {
    await expect(verifyJwt(await idp.token({ aud: ['a', opts.audience] }), idp.jwks(), opts)).resolves.toBeTruthy();
  });
  const refusals = [
    ['wrong issuer', { iss: 'https://evil.test' }, {}, 'wrong_issuer'],
    ['wrong audience', { aud: 'other' }, {}, 'wrong_audience'],
    ['expired', { exp: now - 120 }, {}, 'expired'],
    ['not yet valid', { nbf: now + 600 }, {}, 'not_yet_valid'],
    ['no expiry', { exp: undefined }, {}, 'no_expiry'],
    ['unknown kid', {}, { kid: 'nope' }, 'unknown_key'],
    ['too long', { exp: now + 7200 }, {}, 'too_long']
  ];
  for (const [name, claims, sign, code] of refusals) it(`refuses: ${name}`, async () => {
    const jwt = await idp.token({ aud: opts.audience, ...claims }, sign);
    await expect(verifyJwt(jwt, idp.jwks(), { ...opts, maxLifetime: 3600 })).rejects.toThrow(code);
  });
  it('refuses alg none, HS256 and algorithms not allowed', async () => {
    const enc = o => btoa(JSON.stringify(o)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_');
    for (const alg of ['none', 'HS256']) await expect(verifyJwt(`${enc({ alg })}.${enc({ aud: opts.audience })}.AAAA`, idp.jwks(), opts)).rejects.toThrow('bad_alg');
    await expect(verifyJwt(await idp.token({ aud: opts.audience }), idp.jwks(), { ...opts, algs: ['ES256'] })).rejects.toThrow('bad_alg');
  });
  it('refuses a token signed by another key with the same kid', async () => {
    const other = await fakeOidcIssuer({ issuer: 'https://idp.test' });
    await expect(verifyJwt(await other.token({ aud: opts.audience }), idp.jwks(), opts)).rejects.toThrow('bad_signature');
  });
  it('signs with an imported private JWK', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const priv = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const jwt = await signJwt({ alg: 'ES256', kid: 'k' }, { exp: now + 60 }, await importAlgJwk(priv, 'ES256'));
    const pub = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k' };
    await expect(verifyJwt(jwt, { keys: [pub] })).resolves.toBeTruthy();
  });
});
