// Conformance vectors for network constraints (task B10 N9, spec/relays.md, spec/net-server.md):
// relay hops (`dba-hop+jwt`, verifyRoute) and server round-trip echoes (`dba-rtt+jwt`,
// verifyRttEcho), RTT nonces (rtt.js) and signed address lists (address-lists.js). Frozen: relay credentials use only the published TEST-ONLY conformance issuer
// key in credentials.json; the relay and server keys below are TEST-ONLY too.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { issuerSigner, signCredential, signJws, b64u, createRttChallenger, verifyAddressList, ADDRESS_LIST_TYP, generateKeyPair, exportPublicJwk, importJwk, jwkThumbprint, createProof, signHop, verifyRoute, verifyCredential, rttEcho, verifyRttEcho, HOP_TYP, RTT_ECHO_TYP } from '../packages/verify/src/index.js';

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

// RTT nonces (rtt.js): deterministic for a secret and a clock, so every language must issue and
// check the very same strings.
const rttSecret = new Uint8Array(32).map((_, i) => i + 1);
const issuedMs = 1795017610123; const jkt = fixture.device_jkt; const peer = '203.0.113.7';
const at = ms => createRttChallenger({ secret: rttSecret, now: () => ms });
const issues = [];
for (const args of [{ jkt, peer }, { jkt, peer, samples: 1, best_ms: 17.2 }, { jkt, peer: undefined, samples: 4, best_ms: 3 }, { jkt, peer, samples: 300, best_ms: 1e9 }]) {
  issues.push({ args: { ...args, peer: args.peer ?? null }, nonce: await at(issuedMs).issue(args) });
}
const checks = [];
const addCheck = async (name, nonce, input) => checks.push({ name, nonce, input, expected: await at(input.now_ms).check(nonce, { jkt: input.jkt, peer: input.peer ?? undefined }) });
await addCheck('answered 12 ms later', issues[0].nonce, { jkt, peer, now_ms: issuedMs + 12 });
await addCheck('the best of earlier samples counts', issues[1].nonce, { jkt, peer, now_ms: issuedMs + 40 });
await addCheck('a faster answer beats the earlier best', issues[1].nonce, { jkt, peer, now_ms: issuedMs + 9 });
await addCheck('no peer address', issues[2].nonce, { jkt, peer: null, now_ms: issuedMs + 5 });
await addCheck('another key', issues[0].nonce, { jkt: 'another-thumbprint', peer, now_ms: issuedMs + 12 });
await addCheck('another address', issues[0].nonce, { jkt, peer: '198.51.100.1', now_ms: issuedMs + 12 });
await addCheck('too old', issues[0].nonce, { jkt, peer, now_ms: issuedMs + 10001 });
await addCheck('from the future', issues[0].nonce, { jkt, peer, now_ms: issuedMs - 1 });
await addCheck('tampered', `${issues[0].nonce.slice(0, -2)}AA`, { jkt, peer, now_ms: issuedMs + 12 });
await addCheck('not a timed nonce', 'dpn_abc', { jkt, peer, now_ms: issuedMs + 12 });

// Signed address lists (address-lists.js, spec/credential.md §7a).
const listId = 'adl_VECTORS00001'; const listUri = `https://status.devicebasedauth.org/v1/addresses/${listId}`; const listNow = now;
const listPayload = { iss: fixture.issuer, sub: listUri, id: listId, ver: 3, iat: listNow - 60, exp: listNow + 86400, cidrs: ['198.51.100.0/24', '2001:db8::/32'] };
const signList = (payload, header = {}) => signJws({ typ: ADDRESS_LIST_TYP, kid: signer.kid, ...header }, payload, signer.key);
const lists = [];
const addList = async (name, jwt, input = {}) => { const i = { id: listId, uri: listUri, issuer: fixture.issuer, now: listNow, ...input }; lists.push({ name, jwt, input: i, expected: await verifyAddressList(jwt, { ...i, keys: fixture.jwks }) }); };
await addList('valid list', await signList(listPayload));
await addList('deleted list (tombstone)', await signList({ ...listPayload, ver: 4, deleted: true, cidrs: [] }));
await addList('another list id', await signList(listPayload), { id: 'adl_OTHER0000001' });
await addList('another URI', await signList(listPayload), { uri: 'https://status.devicebasedauth.org/v1/addresses/adl_OTHER0000001' });
await addList('another issuer', await signList({ ...listPayload, iss: 'https://evil.example' }));
await addList('expired beyond the skew', await signList({ ...listPayload, exp: listNow - 61 }));
await addList('expired within the skew', await signList({ ...listPayload, exp: listNow - 60 }));
await addList('wrong type', await signList(listPayload, { typ: 'dba-device+jwt' }));
await addList('unknown kid', await signList(listPayload, { kid: 'nope' }));
await addList('a range that is not a string', await signList({ ...listPayload, cidrs: ['198.51.100.0/24', 7] }));
await addList('version not an integer', await signList({ ...listPayload, ver: 1.5 }));
{ const [h, , sig] = (await signList(listPayload)).split('.'); await addList('tampered ranges', `${h}.${b64u(JSON.stringify({ ...listPayload, cidrs: ['0.0.0.0/0'] }))}.${sig}`); }

writeFileSync(file, JSON.stringify({
  description: `Network constraint conformance: relay hops (${HOP_TYP}, spec/relays.md) and server round-trip echoes (${RTT_ECHO_TYP}, spec/net-server.md). Relay credentials are signed with the TEST-ONLY issuer key in credentials.json; check them for audience devicebasedauth.org at the case's now, and refuse the cids in revoked. All keys here are TEST-ONLY.`,
  routes, server_keys: [serverJwk], test_only_relay_private_jwks: relayKeys.map(k => k.privateJwk), test_only_server_private_jwk: server.privateJwk, echoes,
  rtt: { secret: b64u(rttSecret), issued_ms: issuedMs, issues, checks },
  address_lists: lists
}, null, 2) + '\n');
console.log(`wrote ${routes.length} route, ${echoes.length} echo, ${issues.length + checks.length} RTT and ${lists.length} address list cases`);
