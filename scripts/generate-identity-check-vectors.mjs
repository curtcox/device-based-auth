// Writes spec/vectors/identity-checks.json (spec/identity-checks.md), signed with the TEST-ONLY
// device key of spec/vectors/credentials.json. ES256 signatures differ on every run, so the file is
// frozen once written: pass --resign to rewrite it. Run: node scripts/generate-identity-check-vectors.mjs
import { writeFileSync } from 'node:fs';
import { STATEMENT_TYP, createIdentityReceipt, identityQuestionDigest, identityReceiptPayload, signJws, verifyIdentityReceipt } from '../packages/verify/src/index.js';
import { keepFrozen, testDevice } from './vector-fixtures.mjs';

const FILE = 'spec/vectors/identity-checks.json';
keepFrozen(FILE);
const { privateKey, jwk: publicJwk, credential: fixed, now } = await testDevice();
const AUD = ['hashbin.org', 'devicebasedauth.org'];
const credential = { ...fixed, aud: AUD };

const question = {
  request: 'gtr_VECTOR000000001', entry: 0, binding: 'n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg', person: 'alice', purpose: 'authorize',
  action: 'hashbin:balance:transfer', resource: 'acct_9', audience: 'hashbin.org', device_name: 'Alice’s phone', words: ['amber', 'kettle', 'north', 'violin']
};
const asked = [
  ['a question', question],
  ['null members are empty strings', { ...question, resource: null, device_name: null }],
  ['quotes, a backslash, a line break and other scripts are escaped as JSON.stringify does', { ...question, entry: 2, device_name: 'Ana\'s "old" \\ phone\nжёлтый 📱' }]
];
const questions = [];
for (const [name, value] of asked) questions.push({ name, question: value, request_sha256: await identityQuestionDigest(value) });

const good = await identityReceiptPayload(question, { method: 'call_back', at: now - 10 });
const sign = (payload, header = {}) => signJws({ typ: STATEMENT_TYP, cid: credential.cid, jwk: publicJwk, ...header }, { aud: 'devicebasedauth.org', iat: now, ...payload }, privateKey);
const { method: _method, ...withoutMethod } = good;
const cases = [
  ['on a call', await createIdentityReceipt({ privateKey, publicJwk, credential, question, method: 'call_back', at: now - 10, now })],
  ['in person', await createIdentityReceipt({ privateKey, publicJwk, credential, question, method: 'in_person', now })],
  ['an approval is not a receipt', await sign({ ...good, typ: 'notjustme-approval/1' })],
  ['another version', await sign({ ...good, typ: 'dba-identity-check/2' })],
  ['another answer', await sign({ ...good, answer: 'no' })],
  ['another question', await sign({ ...good, question: 'may_it_go_ahead' })],
  ['another method', await sign({ ...good, method: 'video' })],
  ['no method', await sign(withoutMethod)],
  ['a member that does not belong there', await sign({ ...good, phone: '+1 555 0100' })],
  ['checked after it was signed', await sign({ ...good, at: now + 1 })],
  ['checked ten minutes ago', await sign({ ...good, at: now - 600 })],
  ['checked just under ten minutes ago', await sign({ ...good, at: now - 599 })],
  ['about another request', await sign({ ...good, request: 'gtr_VECTOR000000002' })],
  ['about a question that said something else', await sign({ ...good, request_sha256: questions[1].request_sha256 })],
  ['for another audience', await sign({ ...good, aud: 'hashbin.org' })],
  ['signed too long ago', await sign({ ...good, iat: now - 361, at: now - 400 })],
  ['from another credential', await sign(good, { cid: 'crd_OTHER0001' })]
];
const receipts = [];
for (const [name, jws] of cases) {
  const options = { request: question.request, request_sha256: questions[0].request_sha256, now };
  const expected = await verifyIdentityReceipt(jws, { credential, request: options.request, digest: options.request_sha256, now }).then(found => ({ valid: true, ...found }), error => ({ valid: false, code: error.code }));
  receipts.push({ name, jws, credential_aud: AUD, ...options, expected });
}
writeFileSync(FILE, `${JSON.stringify({
  description: 'Identity check vectors (spec/identity-checks.md): questions with their digests, and receipts, each checked against the "valid credential" of spec/vectors/credentials.json with its aud replaced by credential_aud, at now, for the request and digest given.',
  questions, receipts
}, null, 2)}\n`);
console.log(receipts.map(r => `${(r.expected.valid ? 'ok ' + r.expected.method : r.expected.code).padEnd(24)} ${r.name}`).join('\n'));
