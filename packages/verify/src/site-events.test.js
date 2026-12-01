import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { verifySiteEvent, validateSiteEventPayload, signSiteEvent } from './site-events.js';
import { issuerSigner } from './issuer.js';
import { verifyEvent } from './events.js';
const vectors = JSON.parse(readFileSync(new URL('../../../spec/vectors/site-events.json', import.meta.url)));
const fixture = JSON.parse(readFileSync(new URL('../../../spec/vectors/credentials.json', import.meta.url)));
const options = { jwks: fixture.jwks, issuer: vectors.issuer, account: vectors.account, now: vectors.now };
for (const item of vectors.cases) it(`site event: ${item.name}`, async () => {
  let result;
  try { await verifySiteEvent(item.event, { ...options, ...item.options }); result = { valid: true }; }
  catch (error) { result = { valid: false, code: error.code }; }
  expect(result).toEqual(item.expected);
});
it('requires one unambiguous key and fails closed on a malformed trusted key', async () => {
  const event = vectors.cases[0].event;
  await expect(verifySiteEvent(event, { ...options, jwks: { keys: [...fixture.jwks.keys, ...fixture.jwks.keys] } })).rejects.toMatchObject({ code: 'unknown_kid' });
  await expect(verifySiteEvent(event, { ...options, jwks: { keys: [{ kid: fixture.jwks.keys[0].kid, kty: 'bad' }] } })).rejects.toMatchObject({ code: 'invalid_signature' });
  await expect(verifyEvent(event, { jwks: fixture.jwks, now: vectors.now })).rejects.toMatchObject({ code: 'wrong_type' });
});
it('signs only bounded valid payloads with the emitting site key', async () => {
  const signer = await issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });
  const { payload } = await verifySiteEvent(vectors.cases[0].event, options);
  expect((await verifySiteEvent(await signSiteEvent(payload, signer), options)).payload).toEqual(payload);
  await expect(signSiteEvent({ ...payload, data: { large: 'x'.repeat(4096) } }, signer)).rejects.toMatchObject({ code: 'invalid_claims' });
  await expect(signSiteEvent({ ...payload, data: [] }, signer)).rejects.toMatchObject({ code: 'invalid_claims' });
  expect(validateSiteEventPayload(null)).toEqual(['payload must be an object']);
});
