import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { signLeakedKeys, verifyLeakedKeys, validateLeakedKeysPayload, LEAKED_KEYS_MAX } from './leaked-keys.js';
import { signSiteEvent } from './site-events.js';
import { issuerSigner } from './issuer.js';

// STATUS B12 GH8: leaked-key notices from devicebasedauth.org to a sibling site.
const fixture = JSON.parse(readFileSync(new URL('../../../spec/vectors/credentials.json', import.meta.url)));
const issuer = 'https://devicebasedauth.org';
const now = 1_800_000_000;
const payload = { iss: issuer, aud: 'hashbin.org', jti: 'leak_1', iat: now, keys: [{ token: 'hbk_a.b.c', type: 'hashbin_api_key', url: 'https://github.com/o/r/blob/main/x', source: 'content' }] };
const options = { jwks: fixture.jwks, issuer, audience: 'hashbin.org', now };
const signer = () => issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });

it('round-trips a notice for its own site only, while fresh', async () => {
  const jws = await signLeakedKeys(payload, await signer());
  expect((await verifyLeakedKeys(jws, options)).payload).toEqual(payload);
  await expect(verifyLeakedKeys(jws, { ...options, audience: 'cronly.org' })).rejects.toMatchObject({ code: 'wrong_audience' });
  await expect(verifyLeakedKeys(jws, { ...options, issuer: 'https://other.example' })).rejects.toMatchObject({ code: 'wrong_issuer' });
  await expect(verifyLeakedKeys(jws, { ...options, now: now + 601 })).rejects.toMatchObject({ code: 'stale_notice' });
  await expect(verifyLeakedKeys(jws, { ...options, jwks: { keys: [] } })).rejects.toMatchObject({ code: 'unknown_kid' });
  const tampered = jws.slice(0, -4) + (jws.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  await expect(verifyLeakedKeys(tampered, options)).rejects.toMatchObject({ code: 'invalid_signature' });
});

it('refuses other envelopes and malformed payloads', async () => {
  const event = await signSiteEvent({ iss: issuer, acct: 'acct_1', jti: 'e1', iat: now, type: 'balance.low', data: {} }, await signer());
  await expect(verifyLeakedKeys(event, options)).rejects.toMatchObject({ code: 'wrong_type' });
  await expect(signLeakedKeys({ ...payload, keys: [] }, await signer())).rejects.toMatchObject({ code: 'invalid_claims' });
  await expect(signLeakedKeys({ ...payload, keys: Array(LEAKED_KEYS_MAX + 1).fill(payload.keys[0]) }, await signer())).rejects.toMatchObject({ code: 'invalid_claims' });
  expect(validateLeakedKeysPayload({ ...payload, keys: [{ token: 'x' }] })).toEqual(['each key needs token and type (url and source optional)']);
  expect(validateLeakedKeysPayload(null)).toEqual(['payload must be an object']);
});
