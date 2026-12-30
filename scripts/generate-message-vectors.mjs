// Conformance vectors for the signed messages devicebasedauth.org sends to sites: webhook events
// (spec/events.md) and leaked-key notices (spec/leaked-keys.md). The expected answers are written
// here from the specs, not recorded from the verifier, and the generator refuses to write a file
// the verifier disagrees with. Signatures are frozen and use only the published TEST-ONLY issuer key.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { issuerSigner, signJws, b64u, verifyEvent, EVENT_TYP } from '../packages/verify/src/index.js';
import { verifyLeakedKeys, LEAKED_KEYS_TYP } from '../packages/verify/src/leaked-keys.js';

const fixture = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
const signer = await issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });
const issuer = fixture.issuer; const audience = 'hashbin.org'; const now = 1798500000;
const files = [
  { file: 'spec/vectors/events.json', typ: EVENT_TYP, verify: verifyEvent, build: eventCases, about: 'Webhook events from devicebasedauth.org (spec/events.md)' },
  { file: 'spec/vectors/leaked-keys.json', typ: LEAKED_KEYS_TYP, verify: verifyLeakedKeys, build: leakedKeyCases, about: 'Leaked-key notices from devicebasedauth.org (spec/leaked-keys.md)' }
];

/** Cases every signed message shares: the envelope, the issuer, the audience and the age. */
async function envelope(add, sign, base, stale) {
  const good = await sign(base);
  await add('wrong audience', good, 'wrong_audience', { audience: 'cronly.org' });
  await add('wrong issuer', await sign({ ...base, iss: 'https://issuer.example' }), 'wrong_issuer');
  await add('oldest accepted', await sign({ ...base, iat: now - 600 }));
  await add('too old', await sign({ ...base, iat: now - 601 }), stale);
  await add('furthest accepted in the future', await sign({ ...base, iat: now + 60 }));
  await add('too far in the future', await sign({ ...base, iat: now + 61 }), stale);
  await add('a credential is not a message', await sign(base, { typ: 'dba-device+jwt' }), 'wrong_type');
  await add('a site event is not a message', await sign(base, { typ: 'dba-site-event+jwt' }), 'wrong_type');
  await add('unknown key id', await sign(base, { kid: 'unknown' }), 'unknown_kid');
  await add('not a compact JWS', 'not.a.jws!', 'invalid_format');
  const [header, , signature] = good.split('.');
  await add('tampered payload', `${header}.${b64u(JSON.stringify({ ...base, jti: 'tampered' }))}.${signature}`, 'invalid_signature');
  await add('missing id', await sign({ ...base, jti: undefined }), 'invalid_claims');
  await add('audience as a list', await sign({ ...base, aud: [audience] }), 'invalid_claims');
  await add('fractional time', await sign({ ...base, iat: now + 0.5 }), 'invalid_claims');
}

async function eventCases(add, sign) {
  const credential = { cid: 'crd_vectors', jti: 'crd_vectors.1', exp: now + 3600, revoked_at: now - 10, status: { idx: 4211, uri: 'https://status.devicebasedauth.org/v1/lists/0' } };
  const revoked = { iss: issuer, aud: audience, iat: now, jti: 'evt_vectors', type: 'credentials.revoked', credentials: [credential] };
  const session = { sid: 'sid_vectors', sub: 'acct_vectors', revoked_at: now - 10 };
  const sessions = { iss: issuer, aud: audience, iat: now, jti: 'evt_vectors', type: 'sessions.revoked', sessions: [session] };
  const consent = { iss: issuer, aud: audience, iat: now, jti: 'evt_vectors', type: 'events.consent', account: 'acct_vectors', types: ['balance.low'], version: 1798500000123 };
  const changed = { iss: issuer, aud: audience, iat: now, jti: 'evt_vectors', type: 'account.changed', account: 'acct_vectors', entries: [{ id: 'evt_entry', type: 'gate.deleted', at: now - 1 }] };
  await add('one revoked credential', await sign(revoked));
  await add('a full batch of 100', await sign({ ...revoked, credentials: Array.from({ length: 100 }, (_, i) => ({ cid: `crd_${i}`, jti: `crd_${i}.1`, exp: now, revoked_at: now, status: { idx: i, uri: 'https://status.devicebasedauth.org/v1/lists/0' } })) }));
  await add('one revoked session', await sign(sessions));
  await add('a full batch of 100 sessions', await sign({ ...sessions, sessions: Array.from({ length: 100 }, (_, i) => ({ sid: `sid_${i}`, sub: 'acct_vectors', revoked_at: now })) }));
  await add('a test event', await sign({ iss: issuer, aud: audience, iat: now, jti: 'evt_vectors', type: 'webhook.test' }));
  await add('site-event consent', await sign(consent));
  await add('site-event consent withdrawn', await sign({ ...consent, types: [] }));
  await add('an account change', await sign(changed));
  await add('an account change of a type not known yet', await sign({ ...changed, entries: [{ ...changed.entries[0], type: 'future.kind' }] }));
  await envelope(add, sign, revoked, 'stale_event');
  await add('unknown event type', await sign({ ...revoked, type: 'credentials.deleted' }), 'invalid_claims');
  await add('no credentials', await sign({ ...revoked, credentials: [] }), 'invalid_claims');
  await add('a credential without its status entry', await sign({ ...revoked, credentials: [{ ...credential, status: undefined }] }), 'invalid_claims');
  await add('a negative status index', await sign({ ...revoked, credentials: [{ ...credential, status: { ...credential.status, idx: -1 } }] }), 'invalid_claims');
  await add('a credential without its expiry', await sign({ ...revoked, credentials: [{ ...credential, exp: undefined }] }), 'invalid_claims');
  await add('no sessions', await sign({ ...sessions, sessions: [] }), 'invalid_claims');
  await add('one hundred and one sessions', await sign({ ...sessions, sessions: Array.from({ length: 101 }, (_, i) => ({ sid: `sid_${i}`, sub: 'acct_vectors', revoked_at: now })) }), 'invalid_claims');
  await add('a session without its sid', await sign({ ...sessions, sessions: [{ ...session, sid: undefined }] }), 'invalid_claims');
  await add('a session without its sub', await sign({ ...sessions, sessions: [{ ...session, sub: undefined }] }), 'invalid_claims');
  await add('a session without its revoked_at', await sign({ ...sessions, sessions: [{ ...session, revoked_at: undefined }] }), 'invalid_claims');
  await add('an account change with no entries', await sign({ ...changed, entries: [] }), 'invalid_claims');
  await add('an account change without its account', await sign({ ...changed, account: undefined }), 'invalid_claims');
  await add('an account change whose entry has no id', await sign({ ...changed, entries: [{ type: 'gate.deleted', at: now }] }), 'invalid_claims');
  await add('consent for thirteen types', await sign({ ...consent, types: Array.from({ length: 13 }, (_, i) => `run.t${String.fromCharCode(97 + i)}`) }), 'invalid_claims');
  await add('consent naming a type twice', await sign({ ...consent, types: ['balance.low', 'balance.low'] }), 'invalid_claims');
  await add('consent with version zero', await sign({ ...consent, version: 0 }), 'invalid_claims');
  await add('consent without an account', await sign({ ...consent, account: undefined }), 'invalid_claims');
}

async function leakedKeyCases(add, sign) {
  const key = { token: 'hbk_vectors', type: 'hashbin_api_key', url: 'https://github.com/example/repo/blob/main/.env', source: 'content' };
  const notice = { iss: issuer, aud: audience, iat: now, jti: 'leak_vectors', keys: [key] };
  await add('one key', await sign(notice));
  await add('a key without url or source', await sign({ ...notice, keys: [{ token: key.token, type: key.type }] }));
  await add('fifty keys', await sign({ ...notice, keys: Array.from({ length: 50 }, (_, i) => ({ token: `hbk_${i}`, type: key.type })) }));
  await envelope(add, sign, notice, 'stale_notice');
  await add('no keys', await sign({ ...notice, keys: [] }), 'invalid_claims');
  await add('fifty-one keys', await sign({ ...notice, keys: Array.from({ length: 51 }, (_, i) => ({ token: `hbk_${i}`, type: key.type })) }), 'invalid_claims');
  await add('a key without its type', await sign({ ...notice, keys: [{ token: key.token }] }), 'invalid_claims');
  await add('an unsupported critical extension', await sign(notice, { crit: ['b64'], b64: true }), 'invalid_format');
  await add('larger than 64 KiB', await sign({ ...notice, keys: Array.from({ length: 50 }, () => ({ ...key, token: 'x'.repeat(1024) })) }), 'invalid_format');
}

let failed = false;
for (const { file, typ, verify, build, about } of files) {
  if (existsSync(file) && !process.argv.includes('--resign')) { console.log(`${file} exists; pass --resign to regenerate`); continue; }
  const cases = [];
  const sign = (payload, header = {}) => signJws({ typ, kid: signer.kid, ...header }, payload, signer.key);
  const add = async (name, message, code, options) => {
    let answer;
    try { await verify(message, { jwks: fixture.jwks, issuer, audience, now, ...options }); } catch (error) { answer = error.code ?? String(error); }
    if (answer !== code) { console.error(`${file}: ${name}: the spec says ${code ?? 'valid'}, the verifier ${answer ?? 'valid'}`); failed = true; }
    cases.push({ name, message, ...(options ? { options } : {}), expected: code ? { valid: false, code } : { valid: true } });
  };
  await build(add, sign);
  if (failed) continue;
  writeFileSync(file, `${JSON.stringify({ description: `${about}. TEST-ONLY keys are in credentials.json. Verify each message with these defaults and the case's options.`, issuer, audience, now, cases }, null, 2)}\n`);
  console.log(`wrote ${cases.length} cases to ${file}`);
}
if (failed) process.exit(1);
