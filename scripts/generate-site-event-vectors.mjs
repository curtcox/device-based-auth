// Frozen signatures use only the already-published TEST-ONLY conformance issuer key.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { issuerSigner, signJws, b64u, verifySiteEvent, SITE_EVENT_TYP, SITE_EVENT_TYPES } from '../packages/verify/src/index.js';
const file = 'spec/vectors/site-events.json';
if (existsSync(file) && !process.argv.includes('--resign')) { console.log(`${file} exists; pass --resign to regenerate`); process.exit(0); }
const fixture = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
const signer = await issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });
const issuer = 'https://hashbin.org'; const account = 'acct_vectors'; const now = 1798500000;
const base = { iss: issuer, acct: account, jti: 'evt_vectors_1', iat: now, type: 'balance.low', data: { balance_microdollars: 10000 } };
const raw = (payload = base, header = {}) => signJws({ typ: SITE_EVENT_TYP, kid: signer.kid, ...header }, payload, signer.key);
const cases = [];
const add = (name, event, options = {}) => cases.push({ name, event, options });
const good = await raw();
for (const type of SITE_EVENT_TYPES) add(type, await raw({ ...base, type }));
add('unicode event data', await raw({ ...base, data: { title: '雪 ☃', nested: { list: [1, true, null] } } }));
add('empty event data object', await raw({ ...base, data: {} }));
add('another trusted site origin', await raw({ ...base, iss: 'https://subetha.us' }), { issuer: 'https://subetha.us' });
add('local issuer explicitly pinned', await raw({ ...base, iss: 'http://localhost:8787' }), { issuer: 'http://localhost:8787' });
add('oldest accepted event', await raw({ ...base, iat: now - 600 }));
add('future skew boundary', await raw({ ...base, iat: now + 60 }));
add('stale event', await raw({ ...base, iat: now - 601 }));
add('future event', await raw({ ...base, iat: now + 61 }));
add('wrong account', good, { account: 'acct_other' });
add('missing expected account', good, { account: null });
add('wrong issuer', good, { issuer: 'https://cronly.org' });
add('missing expected issuer', good, { issuer: null });
add('credentials cannot be events', await raw(base, { typ: 'dba-device+jwt' }));
add('revocation webhook is a different protocol', await raw(base, { typ: 'dba-event+jwt' }));
add('unknown kid', await raw(base, { kid: 'unknown' }));
add('missing kid', await raw(base, { kid: null }));
add('unsupported critical extension', await raw(base, { crit: ['b64'], b64: true }));
for (const [name, change] of [['bad account', { acct: '../other' }], ['account with trailing newline', { acct: 'acct_vectors\n' }], ['id with trailing newline', { jti: 'evt_1\n' }], ['bad event id', { jti: '' }], ['negative time', { iat: -1 }], ['boolean time', { iat: true }], ['fractional time', { iat: now + 0.5 }], ['unknown event', { type: 'run.deleted' }], ['array data', { data: [] }], ['null data', { data: null }], ['string data', { data: 'x' }]]) add(name, await raw({ ...base, ...change }));
add('issuer with path is not an origin', await raw({ ...base, iss: `${issuer}/path` }), { issuer: `${issuer}/path` });
add('issuer with trailing newline', await raw({ ...base, iss: `${issuer}\n` }), { issuer: `${issuer}\n` });
add('public HTTP issuer refused', await raw({ ...base, iss: 'http://hashbin.org' }), { issuer: 'http://hashbin.org' });
add('oversized signed event', await raw({ ...base, data: { text: 'x'.repeat(4096) } }));
add('malformed compact JWS', 'not.a.jws!');
{ const [header, , signature] = good.split('.'); add('tampered data', `${header}.${b64u(JSON.stringify({ ...base, data: { balance_microdollars: 999999 } }))}.${signature}`); }
add('invalid verifier clock', good, { now: -1 });
for (const item of cases) {
  try { await verifySiteEvent(item.event, { jwks: fixture.jwks, issuer, account, now, ...item.options }); item.expected = { valid: true }; }
  catch (error) { item.expected = { valid: false, code: error.code }; }
}
writeFileSync(file, JSON.stringify({ description: 'Site event conformance. TEST-ONLY keys are in credentials.json. No network or replay store is implicit.', issuer, account, now, cases }, null, 2) + '\n');
console.log(`wrote ${cases.length} site event cases`);
