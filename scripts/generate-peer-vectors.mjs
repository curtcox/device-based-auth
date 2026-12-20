// Conformance vectors for peer proofs (spec/peers.md). The expected answers are written here from
// the spec, not recorded from the verifier, and the generator refuses to write a file the verifier
// disagrees with. Signatures are frozen and use only the published TEST-ONLY device key.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { b64u, createPeerProof, decodeJws, deviceKeyId, exportPublicJwk, generateKeyPair, importJwk, signJws, verifyPeerProof, PEER_TYP } from '../packages/verify/src/index.js';

const file = 'spec/vectors/peers.json';
if (existsSync(file) && !process.argv.includes('--resign')) { console.log(`${file} exists; pass --resign to regenerate`); process.exit(0); }
const fixture = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
const deviceJwk = fixture.test_only_device_private_jwk;
const privateKey = await importJwk(deviceJwk, 'sign');
const jwk = { kty: 'EC', crv: 'P-256', x: deviceJwk.x, y: deviceJwk.y };
const credentialJws = fixture.credentials.find(c => c.name === 'valid credential').jws;
const credential = decodeJws(credentialJws).payload;
const now = credential.iat + 100;
const me = `device:${deviceKeyId('A'.repeat(43))}`; const chal = 'C'.repeat(43); const theirs = 'P'.repeat(43);
const url = 'https://portal.example/session';
const answer = { use: 'answer', to: me, peer_chal: chal, chal: theirs, iat: now };
const finish = { use: 'finish', to: me, peer_chal: chal, iat: now };
const server = { use: 'server', to: me, peer_chal: 'dpop-proof-id-01', htu: url, iat: now };
const asked = { answer: { use: 'answer', to: me, peer_chal: chal }, finish: { use: 'finish', to: me, peer_chal: chal }, server: { use: 'server', to: me, peer_chal: 'dpop-proof-id-01', htu: url } };
const sign = (payload, header = {}, key = privateKey) => signJws({ typ: PEER_TYP, cid: credential.cid, jwk, ...header }, payload, key);
const cases = []; let failed = false;
async function add(name, proof, expect, code, options = {}) {
  const c = { name, proof, expect: { ...asked[expect], ...options.expect }, now: options.now ?? now };
  let found;
  try { await verifyPeerProof(proof, { credential, ...c.expect, now: c.now }); } catch (error) { found = error.code ?? String(error); }
  if (found !== code) { console.error(`${name}: the spec says ${code ?? 'valid'}, the verifier ${found ?? 'valid'}`); failed = true; }
  cases.push({ ...c, expected: code ? { valid: false, code } : { valid: true } });
}
const other = await generateKeyPair(true);
const good = await sign(answer); const [h, , s] = good.split('.');
await add('an answer', await createPeerProof({ privateKey, publicJwk: jwk, credential, use: 'answer', to: me, peer_chal: chal, chal: theirs, now }), 'answer');
await add('a finish', await sign(finish), 'finish');
await add('a server proof', await sign(server), 'server');
await add('an answer bound to the channel', await sign({ ...answer, cb: 'channel-1' }), 'answer', undefined, { expect: { cb: 'channel-1' } });
await add('with a claim not known yet', await sign({ ...answer, future: true }), 'answer');
await add('last accepted second', good, 'answer', undefined, { now: now + 120 });
await add('too old', good, 'answer', 'stale_proof', { now: now + 121 });
await add('first accepted second', good, 'answer', undefined, { now: now - 60 });
await add('from the future', good, 'answer', 'stale_proof', { now: now - 61 });
await add('for another device', good, 'answer', 'wrong_addressee', { expect: { to: `device:${deviceKeyId('B'.repeat(43))}` } });
await add('answering another challenge', good, 'answer', 'wrong_challenge', { expect: { peer_chal: 'D'.repeat(43) } });
await add('for another channel', await sign({ ...answer, cb: 'channel-1' }), 'answer', 'wrong_channel', { expect: { cb: 'channel-2' } });
await add('bound to no channel, when one is expected', good, 'answer', 'wrong_channel', { expect: { cb: 'channel-1' } });
await add('bound to a channel, when none is expected', await sign({ ...answer, cb: 'channel-1' }), 'answer', 'wrong_channel');
await add('a server proof for another URL', await sign(server), 'server', 'wrong_channel', { expect: { htu: 'https://portal.example/other' } });
await add('an answer used as a finish', good, 'finish', 'invalid_peer_proof');
await add('a finish used as an answer', await sign(finish), 'answer', 'invalid_peer_proof');
await add('a server proof used as a finish', await sign({ ...server, peer_chal: chal }), 'finish', 'invalid_peer_proof');
await add('for an unknown use', await sign({ ...finish, use: 'hello' }), 'finish', 'invalid_peer_proof');
await add('an answer without a challenge', await sign({ ...answer, chal: undefined }), 'answer', 'invalid_peer_proof');
await add('an answer with a short challenge', await sign({ ...answer, chal: 'short' }), 'answer', 'invalid_peer_proof');
await add('a finish with a challenge', await sign({ ...finish, chal: theirs }), 'finish', 'invalid_peer_proof');
await add('a server proof without a URL', await sign({ ...server, htu: undefined }), 'server', 'invalid_peer_proof');
await add('a finish with a URL', await sign({ ...finish, htu: url }), 'finish', 'invalid_peer_proof');
await add('for a role', await sign({ ...answer, to: 'role:role_PortalMonitors1' }), 'answer', 'invalid_peer_proof');
await add('without the challenge it answers', await sign({ ...answer, peer_chal: undefined }), 'answer', 'invalid_peer_proof');
await add('with a binding that is not a string', await sign({ ...answer, cb: 1 }), 'answer', 'invalid_peer_proof');
await add('without a time', await sign({ ...answer, iat: undefined }), 'answer', 'invalid_peer_proof');
await add('fractional time', await sign({ ...answer, iat: now + 0.5 }), 'answer', 'invalid_peer_proof');
await add('naming another credential', await sign(answer, { cid: 'crd_OTHER00001' }), 'answer', 'wrong_credential');
await add('signed by another key', await sign(answer, { jwk: await exportPublicJwk(other.publicKey) }, other.privateKey), 'answer', 'key_mismatch');
await add('claiming the credential key, signed by another', await sign(answer, {}, other.privateKey), 'answer', 'invalid_signature');
await add('with a tampered payload', `${h}.${b64u(JSON.stringify({ ...answer, chal: 'E'.repeat(43) }))}.${s}`, 'answer', 'invalid_signature');
await add('without a jwk', await sign(answer, { jwk: undefined }), 'answer', 'invalid_peer_proof');
await add('a message is not a peer proof', await sign(answer, { typ: 'dba-message+jwt' }), 'answer', 'wrong_type');
await add('not a compact JWS', 'not-a-jws', 'answer', 'invalid_format');
await add('larger than 4096 characters', await sign({ ...answer, pad: 'x'.repeat(3200) }), 'answer', 'invalid_format');
if (failed) process.exit(1);
const description = 'Peer proofs (spec/peers.md). Verify each proof with the payload of credentials.json\'s "valid credential" against expect (use, to, peer_chal, and cb and htu where given) at now. TEST-ONLY keys are in credentials.json.';
writeFileSync(file, `${JSON.stringify({ description, cases }, null, 2)}\n`);
console.log(`wrote ${cases.length} cases to ${file}`);
