import { generateKeyPair, exportPublicJwk, jwkThumbprint } from '../packages/verify/src/index.js';

/** A device's non-extractable key: { privateKey, publicJwk, jkt }. */
export async function deviceKey() {
  const { privateKey, publicKey } = await generateKeyPair(false);
  const publicJwk = await exportPublicJwk(publicKey);
  return { privateKey, publicJwk, jkt: await jwkThumbprint(publicJwk) };
}
