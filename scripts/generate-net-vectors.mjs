// Conformance vectors for network constraints (task B10 N9, spec/relays.md, spec/net-server.md):
// relay hops (`dba-hop+jwt`, verifyRoute) and server round-trip echoes (`dba-rtt+jwt`,
// verifyRttEcho). Frozen: relay credentials use only the published TEST-ONLY conformance issuer
// key in credentials.json; the relay and server keys below are TEST-ONLY too.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { issuerSigner, signCredential, signJws, b64u, generateKeyPair, exportPublicJwk, importJwk, jwkThumbprint, createProof, signHop, verifyRoute, verifyCredential, rttEcho, verifyRttEcho, HOP_TYP, RTT_ECHO_TYP } from '../packages/verify/src/index.js';

const file = 'spec/vectors/net.json';
if (existsSync(file) && !process.argv.includes('--resign')) { console.log(`${file} exists; pass --resign to regenerate`); process.exit(0); }
const fixture = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
const signer = await issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });
const now = 1795017610; const account = 'acct_vectors'; const audience = 'hashbin.org';
const keyPair = async () => { const pair = await generateKeyPair(true); return { privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey), privateKey: pair.privateKey, publicJwk: await exportPublicJwk(pair.publicKey) }; };
const relayKeys = [await keyPair(), await keyPair()];
const strangerKey = await keyPair();

/** A relay's credential: audience devicebasedauth.org, `dba:relay:forward` for hashbin.org, egress ranges. */
async function relayCredential(n, { acct = account, egress = [`198.51.100.${n * 16}/28`], resources = [audience] } = {}) {
  return signCredential({
    iss: fixture.issuer, sub: `dev_RELAY000${n}`, acct, aud: ['devicebasedauth.org'], cid: `crd_RELAY000${n}`, jti: `crd_RELAY000${n}.1`,
    iat: now - 600, nbf: now - 600, exp: now + 86400, cnf: { jkt: await jwkThumbprint(relayKeys[n].publicJwk) },
    device: { name: `Vector relay ${n}`, kind: 'server', key_protection: 'software', relay: { egress } },
    grants: [{ actions: ['dba:relay:forward'], resources }], status: { status_list: { idx: 10 + n, uri: 'https://devicebasedauth.org/status/v1/lists/0' } }, ver: 1
  }, signer);
}
const credentials = [await relayCredential(0), await relayCredential(1)];
const devicePrivate = await importJwk(fixture.test_only_device_private_jwk);
const proof = await createProof({ privateKey: devicePrivate, publicJwk: { ...fixture.test_only_device_private_jwk, d: undefined }, method: 'POST', url: 'https://hashbin.org/api/content', now, jti: 'vector-proof-1' });
const hop = (n, change = {}) => signHop({ privateKey: (change.key ?? relayKeys[n]).privateKey, publicJwk: (change.key ?? relayKeys[n]).publicJwk, relay: `dev_RELAY000${n}`, rcid: `crd_RELAY000${n}.1`, prev: n === 0 ? '203.0.113.7' : '198.51.100.5', proof, n, now, jti: `hop-${n}`, ...change.claims });

const routes = [];
const route = (name, input) => routes.push({ name, input: { proof, peer: '198.51.100.20', audience, account, now, revoked: [], ...input } });
route('one hop', { hops: [await hop(0)], credentials: [credentials[0]], peer: '198.51.100.5' });
route('two hops', { hops: [await hop(0), await hop(1)], credentials });
route('chain break: the last relay sent from outside its egress', { hops: [await hop(0), await hop(1)], credentials, peer: '192.0.2.9' });
route('chain break: the first relay did not send to the second', { hops: [await hop(0), await hop(1, { claims: { prev: '192.0.2.10' } })], credentials });
route('hop signed for another request (wrong ath)', { hops: [await hop(0, { claims: { ath: b64u('another request') } })], credentials: [credentials[0]], peer: '198.51.100.5' });
route('revoked relay', { hops: [await hop(0)], credentials: [credentials[0]], peer: '198.51.100.5', revoked: ['crd_RELAY0000'] });
route('relay of another account', { hops: [await hop(0)], credentials: [await relayCredential(0, { acct: 'acct_other' })], peer: '198.51.100.5' });
route('hop signed with a key other than the relay credential\'s', { hops: [await hop(0, { key: strangerKey })], credentials: [credentials[0]], peer: '198.51.100.5' });
route('hops out of order', { hops: [await hop(1), await hop(0)], credentials: [credentials[1], credentials[0]] });
route('stale hop', { hops: [await hop(0, { claims: { now: now - 61 } })], credentials: [credentials[0]], peer: '198.51.100.5' });
route('relay not allowed to forward to this site', { hops: [await hop(0)], credentials: [await relayCredential(0, { resources: ['cronly.org'] })], peer: '198.51.100.5' });
route('relay with no egress', { hops: [await hop(0)], credentials: [await relayCredential(0, { egress: [] })], peer: '198.51.100.5' });
route('missing relay credential', { hops: [await hop(0), await hop(1)], credentials: [credentials[0]] });
{ const [header, , signature] = (await hop(0)).split('.'); route('tampered hop', { hops: [`${header}.${b64u(JSON.stringify({ relay: 'dev_RELAY0000', rcid: 'crd_RELAY0000.1', prev: '203.0.113.99', ath: 'x', n: 0, iat: now, jti: 'hop-0' }))}.${signature}`], credentials: [credentials[0]], peer: '198.51.100.5' }); }
route('a hop that is not a hop', { hops: [await signJws({ typ: 'dpop+jwt', jwk: relayKeys[0].publicJwk }, { n: 0 }, relayKeys[0].privateKey)], credentials: [credentials[0]], peer: '198.51.100.5' });

/** How the vectors' relay credentials are checked: signature and lifetime for devicebasedauth.org, and `revoked` cids refused. */
const verifyRelayFor = revoked => async jws => {
  const { payload } = await verifyCredential(jws, { jwks: fixture.jwks, issuer: fixture.issuer, audience: 'devicebasedauth.org', now });
  if (revoked.includes(payload.cid)) throw new Error('revoked');
  return payload;
};
for (const item of routes) item.expected = await verifyRoute({ ...item.input, verifyRelay: verifyRelayFor(item.input.revoked) });

const server = await keyPair(); const serverJwk = { ...server.publicJwk, kid: 'srv-vectors-1' };
const challenge = b64u(new Uint8Array(32).fill(9));
const url = 'https://hashbin.org/api/content';
const asked = (method = 'HEAD', target = url) => new Request(target, { method, headers: { 'DBA-RTT-Challenge': challenge } });
const echo = async (request = asked(), options = {}) => (await rttEcho(request, { privateKey: server.privateKey, kid: 'srv-vectors-1', now, ...options }))['DBA-RTT'];
const echoes = [];
const addEcho = (name, value, input = {}) => echoes.push({ name, echo: value, input: { challenge, method: 'HEAD', url, now, ...input } });
const good = await echo();
addEcho('valid echo', good);
addEcho('valid echo for a GET with a query', await echo(asked('GET', `${url}?page=2`)), { method: 'GET', url: `${url}?page=2` });
addEcho('another challenge', good, { challenge: b64u(new Uint8Array(32).fill(8)) });
addEcho('another method', good, { method: 'GET' });
addEcho('another URL', good, { url: 'https://hashbin.org/api/other' });
addEcho('stale echo', good, { now: now + 61 });
addEcho('unknown kid', await echo(asked(), { kid: 'srv-other' }));
addEcho('wrong type', await signJws({ typ: HOP_TYP, kid: 'srv-vectors-1' }, { chal: challenge, htm: 'HEAD', htu: url, iat: now }, server.privateKey));
{ const [header, , signature] = good.split('.'); addEcho('tampered echo', `${header}.${b64u(JSON.stringify({ chal: challenge, htm: 'GET', htu: url, iat: now }))}.${signature}`, { method: 'GET' }); }
addEcho('not a JWS', 'not.a.jws!');
for (const item of echoes) item.expected = { valid: await verifyRttEcho(item.echo, { keys: [serverJwk], ...item.input }) };

writeFileSync(file, JSON.stringify({
  description: `Network constraint conformance: relay hops (${HOP_TYP}, spec/relays.md) and server round-trip echoes (${RTT_ECHO_TYP}, spec/net-server.md). Relay credentials are signed with the TEST-ONLY issuer key in credentials.json; check them for audience devicebasedauth.org at the case's now, and refuse the cids in revoked. All keys here are TEST-ONLY.`,
  routes, server_keys: [serverJwk], test_only_relay_private_jwks: relayKeys.map(k => k.privateJwk), test_only_server_private_jwk: server.privateJwk, echoes
}, null, 2) + '\n');
console.log(`wrote ${routes.length} route and ${echoes.length} echo cases`);
