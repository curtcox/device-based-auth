// What the scripts/generate-*-vectors.mjs share: the published TEST-ONLY keys and credentials of
// spec/vectors/credentials.json, and the relays of net.json's routes.
import { existsSync, readFileSync } from 'node:fs';
import { decodeJws, importJwk, issuerSigner, jwkThumbprint, signCredential, verifyCredential } from '../packages/verify/src/index.js';

/** Signatures are frozen: stop here if `file` exists, unless asked to --resign. */
export function keepFrozen(file) {
  if (existsSync(file) && !process.argv.includes('--resign')) { console.log(`${file} exists; pass --resign to regenerate`); process.exit(0); }
}

/**
 * The cases `file` already holds, by name, so that a generator signs only new ones. Empty when the
 * file does not exist or everything is asked to be signed again (--resign).
 */
export function frozenCases(file) {
  if (!existsSync(file) || process.argv.includes('--resign')) return new Map();
  return new Map(JSON.parse(readFileSync(file, 'utf8')).cases.map(item => [item.name, item]));
}

export const fixture = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
export const issuerKey = () => issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });

/** The TEST-ONLY device: its key, its valid credential, and a time that credential is live. */
export async function testDevice() {
  const deviceJwk = fixture.test_only_device_private_jwk;
  const credentialJws = fixture.credentials.find(c => c.name === 'valid credential').jws;
  const credential = decodeJws(credentialJws).payload;
  return { privateKey: await importJwk(deviceJwk, 'sign'), jwk: { kty: 'EC', crv: 'P-256', x: deviceJwk.x, y: deviceJwk.y }, credentialJws, credential, now: credential.iat + 100 };
}

/** The relays of the route vectors, whose credentials are for `account` to forward to `audience`. */
export async function vectorRelays(relayKeys, { now, account, audience }) {
  const signer = await issuerKey();
  /** A relay's credential: audience devicebasedauth.org, `dba:relay:forward`, egress ranges. */
  const relayCredential = async (n, { acct = account, egress = [`198.51.100.${n * 16}/28`], resources = [audience] } = {}) => signCredential({
    iss: fixture.issuer, sub: `dev_RELAY000${n}`, acct, aud: ['devicebasedauth.org'], cid: `crd_RELAY000${n}`, jti: `crd_RELAY000${n}.1`,
    iat: now - 600, nbf: now - 600, exp: now + 86400, cnf: { jkt: await jwkThumbprint(relayKeys[n].publicJwk) },
    device: { name: `Vector relay ${n}`, kind: 'server', key_protection: 'software', relay: { egress } },
    grants: [{ actions: ['dba:relay:forward'], resources }], status: { status_list: { idx: 10 + n, uri: 'https://devicebasedauth.org/status/v1/lists/0' } }, ver: 1
  }, signer);
  /** How they are checked: signature and lifetime for devicebasedauth.org, and `revoked` cids refused. */
  const verifyRelayFor = revoked => async jws => {
    const { payload } = await verifyCredential(jws, { jwks: fixture.jwks, issuer: fixture.issuer, audience: 'devicebasedauth.org', now });
    if (revoked.includes(payload.cid)) throw new Error('revoked');
    return payload;
  };
  return { relayCredential, verifyRelayFor };
}
