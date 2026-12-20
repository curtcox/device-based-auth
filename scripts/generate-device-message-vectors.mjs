// Conformance vectors for device messages (spec/messages.md). The expected answers are written here
// from the spec, not recorded from the verifier, and the generator refuses to write a file the
// verifier disagrees with. Signatures are frozen and use only the published TEST-ONLY device key.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { b64u, createMessage, decodeJws, deviceKeyId, exportPublicJwk, generateKeyPair, importJwk, signJws, verifyMessage, MESSAGE_TYP } from '../packages/verify/src/index.js';

const file = 'spec/vectors/messages.json';
if (existsSync(file) && !process.argv.includes('--resign')) { console.log(`${file} exists; pass --resign to regenerate`); process.exit(0); }
const fixture = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
const deviceJwk = fixture.test_only_device_private_jwk;
const privateKey = await importJwk(deviceJwk, 'sign');
const jwk = { kty: 'EC', crv: 'P-256', x: deviceJwk.x, y: deviceJwk.y };
const credentialJws = fixture.credentials.find(c => c.name === 'valid credential').jws;
const credential = decodeJws(credentialJws).payload;
const now = credential.iat + 100;
const me = `device:${deviceKeyId('A'.repeat(43))}`; const role = 'role:role_PortalMonitors1';
const names = ['portal.example', me, role];
const base = { act: 'portal:login:request', res: `device:${deviceKeyId(credential.cnf.jkt)}`, to: role, iat: now, exp: now + 600, jti: 'vector-message-0001', body: { browser: 'Firefox' } };
const sign = (payload, header = {}, key = privateKey) => signJws({ typ: MESSAGE_TYP, cid: credential.cid, jwk, ...header }, payload, key);
const cases = []; let failed = false;
async function add(name, message, code, options = {}) {
  const c = { name, message, names, now, ...options };
  let answer;
  try { await verifyMessage(message, { credential, names: c.names, now: c.now }); } catch (error) { answer = error.code ?? String(error); }
  if (answer !== code) { console.error(`${name}: the spec says ${code ?? 'valid'}, the verifier ${answer ?? 'valid'}`); failed = true; }
  cases.push({ ...c, expected: code ? { valid: false, code } : { valid: true } });
}
const { body: _body, res: _res, ...bare } = base;
const other = await generateKeyPair(true);
const good = await sign(base); const [h, , s] = good.split('.');
await add('to a role', await createMessage({ privateKey, publicJwk: jwk, credential, act: base.act, res: base.res, to: role, body: base.body, now, jti: base.jti }));
await add('to an audience, without a resource or body', await sign({ ...bare, to: 'portal.example' }));
await add('to a device', await sign({ ...base, to: me }));
await add('with the digest of a body sent beside it', await sign({ ...bare, body_sha256: '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU' }));
await add('with a null body', await sign({ ...base, body: null }));
await add('with a claim not known yet', await sign({ ...base, future: true }));
await add('naming where it may be published', await sign({ ...base, via: 'subetha.us/@alice/portal' }));
await add('last accepted second', good, undefined, { now: now + 660 });
await add('expired', good, 'stale_message', { now: now + 661 });
await add('first accepted second', good, undefined, { now: now - 60 });
await add('from the future', good, 'stale_message', { now: now - 61 });
await add('to a role the receiver does not hold', good, 'wrong_addressee', { names: ['portal.example', me] });
await add('to another audience', await sign({ ...base, to: 'cronly.org' }), 'wrong_addressee');
await add('for a receiver with no names', good, 'wrong_addressee', { names: [] });
await add('lives longer than ten minutes', await sign({ ...base, exp: now + 601 }), 'invalid_message');
await add('expires when it is signed', await sign({ ...base, exp: now }), 'invalid_message');
await add('without an expiry', await sign({ ...base, exp: undefined }), 'invalid_message');
await add('fractional time', await sign({ ...base, iat: now + 0.5 }), 'invalid_message');
await add('without an action', await sign({ ...base, act: undefined }), 'invalid_message');
await add('with a wildcard action', await sign({ ...base, act: 'portal:*' }), 'invalid_message');
await add('with a resource that is not a string', await sign({ ...base, res: ['x'] }), 'invalid_message');
await add('to a list', await sign({ ...base, to: [role] }), 'invalid_message');
await add('to a malformed device', await sign({ ...base, to: 'device:laptop' }), 'invalid_message');
await add('to a malformed role', await sign({ ...base, to: 'role:monitors' }), 'invalid_message');
await add('to an unknown kind of name', await sign({ ...base, to: 'group:grp_1' }), 'invalid_message');
await add('published anywhere', await sign({ ...base, via: 'subetha.us/*' }), 'invalid_message');
await add('published at a list', await sign({ ...base, via: ['subetha.us/@alice/portal'] }), 'invalid_message');
await add('published at an empty address', await sign({ ...base, via: '' }), 'invalid_message');
await add('without an id', await sign({ ...base, jti: undefined }), 'invalid_message');
await add('with a short id', await sign({ ...base, jti: 'short' }), 'invalid_message');
await add('with a body and a digest', await sign({ ...base, body_sha256: 'A'.repeat(43) }), 'invalid_message');
await add('with a malformed digest', await sign({ ...bare, body_sha256: 'abc' }), 'invalid_message');
await add('naming another credential', await sign(base, { cid: 'crd_OTHER00001' }), 'wrong_credential');
await add('signed by another key', await sign(base, { jwk: await exportPublicJwk(other.publicKey) }, other.privateKey), 'key_mismatch');
await add('claiming the credential key, signed by another', await sign(base, {}, other.privateKey), 'invalid_signature');
await add('with a tampered payload', `${h}.${b64u(JSON.stringify({ ...base, act: 'portal:admin' }))}.${s}`, 'invalid_signature');
await add('without a jwk', await sign(base, { jwk: undefined }), 'invalid_message');
await add('a statement is not a message', await sign(base, { typ: 'dba-statement+jwt' }), 'wrong_type');
await add('the credential is not a message', credentialJws, 'wrong_type');
await add('not a compact JWS', 'not-a-jws', 'invalid_format');
await add('larger than 16384 characters', await sign({ ...base, body: 'x'.repeat(13000) }), 'invalid_format');
if (failed) process.exit(1);
const description = 'Device messages (spec/messages.md). Verify each message with the payload of credentials.json\'s "valid credential", as a receiver that answers to names, at now. TEST-ONLY keys are in credentials.json.';
writeFileSync(file, `${JSON.stringify({ description, cases }, null, 2)}\n`);
console.log(`wrote ${cases.length} cases to ${file}`);
