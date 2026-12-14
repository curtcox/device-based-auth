// Conformance vectors for response hops (`dba-rhop+jwt`, verifyResponseRoute; done/server_routes.md,
// spec/relays.md §2a), added to spec/vectors/net.json as `response_routes`. They reuse the frozen
// TEST-ONLY relay keys already in that file and the TEST-ONLY issuer key in credentials.json, so the
// other cases there are untouched. Frozen: written only when missing, or with --resign.
import { readFileSync, writeFileSync } from 'node:fs';
import { issuerSigner, signCredential, signJws, b64u, importJwk, jwkThumbprint, signResponseHop, verifyResponseRoute, verifyCredential } from '../packages/verify/src/index.js';

const file = 'spec/vectors/net.json';
const vectors = JSON.parse(readFileSync(file, 'utf8'));
if (vectors.response_routes && !process.argv.includes('--resign')) { console.log(`${file} has response_routes; pass --resign to regenerate them`); process.exit(0); }
const fixture = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
const signer = await issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });
const now = 1795017610; const account = 'acct_vectors'; const audience = 'hashbin.org';
const url = 'https://hashbin.org/api/content'; const method = 'HEAD';
const chal = b64u(new Uint8Array(32).fill(5));
const keyOf = async jwk => ({ privateKey: await importJwk(jwk), publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } });
const relayKeys = await Promise.all(vectors.test_only_relay_private_jwks.map(keyOf));

async function relayCredential(n, { acct = account, egress = [`198.51.100.${n * 16}/28`], resources = [audience] } = {}) {
  return signCredential({
    iss: fixture.issuer, sub: `dev_RELAY000${n}`, acct, aud: ['devicebasedauth.org'], cid: `crd_RELAY000${n}`, jti: `crd_RELAY000${n}.1`,
    iat: now - 600, nbf: now - 600, exp: now + 86400, cnf: { jkt: await jwkThumbprint(relayKeys[n].publicJwk) },
    device: { name: `Vector relay ${n}`, kind: 'server', key_protection: 'software', relay: { egress } },
    grants: [{ actions: ['dba:relay:forward'], resources }], status: { status_list: { idx: 10 + n, uri: 'https://devicebasedauth.org/status/v1/lists/0' } }, ver: 1
  }, signer);
}
const credentials = [await relayCredential(0), await relayCredential(1)];
// Relay 0 heard the device at 203.0.113.7 and connected to relay 1 (or, alone, the site at 192.0.2.80);
// relay 1 heard relay 0 from inside relay 0's egress and connected to the site.
const hop = (n, { key, claims = {}, last = true } = {}) => signResponseHop({
  privateKey: (key ?? relayKeys[n]).privateKey, publicJwk: (key ?? relayKeys[n]).publicJwk, relay: `dev_RELAY000${n}`, rcid: `crd_RELAY000${n}.1`, n, chal, method, url,
  prev: n === 0 ? '203.0.113.7' : '198.51.100.5', upstream: last ? '192.0.2.80' : '198.51.100.20', status: 200, now, jti: `rhop-${n}`, ...claims });
const stranger = await keyOf({ ...vectors.test_only_relay_private_jwks[1] });

const cases = [];
const add = (name, input) => cases.push({ name, input: { chal, method, url, audience, account, now, revoked: [], ...input } });
add('one hop', { hops: [await hop(0)], credentials: [credentials[0]] });
add('two hops', { hops: [await hop(0, { last: false }), await hop(1)], credentials });
add('chain break: the second relay heard the request from outside the first relay\'s egress', { hops: [await hop(0, { last: false }), await hop(1, { claims: { prev: '192.0.2.10' } })], credentials });
add('another challenge', { hops: [await hop(0, { claims: { chal: b64u(new Uint8Array(32).fill(6)) } })], credentials: [credentials[0]] });
add('another URL', { hops: [await hop(0, { claims: { url: 'https://evil.example/api/content' } })], credentials: [credentials[0]] });
add('another method', { hops: [await hop(0, { claims: { method: 'GET' } })], credentials: [credentials[0]] });
add('revoked relay', { hops: [await hop(0)], credentials: [credentials[0]], revoked: ['crd_RELAY0000'] });
add('relay of another account', { hops: [await hop(0)], credentials: [await relayCredential(0, { acct: 'acct_other' })] });
add('hop signed with a key other than the relay credential\'s', { hops: [await hop(0, { key: stranger })], credentials: [credentials[0]] });
add('hops out of order', { hops: [await hop(1), await hop(0, { last: false })], credentials: [credentials[1], credentials[0]] });
add('stale hop', { hops: [await hop(0, { claims: { now: now - 61 } })], credentials: [credentials[0]] });
add('relay not allowed to forward to this site', { hops: [await hop(0)], credentials: [await relayCredential(0, { resources: ['cronly.org'] })] });
add('relay with no egress', { hops: [await hop(0)], credentials: [await relayCredential(0, { egress: [] })] });
add('missing relay credential', { hops: [await hop(0, { last: false }), await hop(1)], credentials: [credentials[0]] });
add('no hops', { hops: [], credentials: [] });
add('upstream that is not an address', { hops: [await hop(0, { claims: { upstream: 'hashbin.org' } })], credentials: [credentials[0]] });
add('a request hop instead of a response hop', { hops: [await signJws({ typ: 'dba-hop+jwt', jwk: relayKeys[0].publicJwk }, { relay: 'dev_RELAY0000', rcid: 'crd_RELAY0000.1', n: 0, iat: now }, relayKeys[0].privateKey)], credentials: [credentials[0]] });

const verifyRelayFor = revoked => async jws => {
  const { payload } = await verifyCredential(jws, { jwks: fixture.jwks, issuer: fixture.issuer, audience: 'devicebasedauth.org', now });
  if (revoked.includes(payload.cid)) throw new Error('revoked');
  return payload;
};
for (const item of cases) item.expected = await verifyResponseRoute({ ...item.input, verifyRelay: verifyRelayFor(item.input.revoked) });

vectors.response_routes_description = 'Response hops (dba-rhop+jwt, done/server_routes.md): check them as verifyResponseRoute does, relay credentials as for routes. Like request routes they are checked by the JS CLI and SDK only; the Python and Go verifiers need not pass them.';
vectors.response_routes = cases;
writeFileSync(file, JSON.stringify(vectors, null, 2) + '\n');
console.log(`wrote ${cases.length} response route cases`);
