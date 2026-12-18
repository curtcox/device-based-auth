// Writes spec/vectors/*.json. Evaluation cases are hand-written in scripts/vectors/;
// credential vectors are signed once with a published TEST-ONLY key and then frozen.
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { cases } from './vectors/evaluation-cases.mjs';
import { generateKeyPair, exportPublicJwk, jwkThumbprint, issuerSigner, jwksFor, signCredential, createProof, b64u, signStatusList, setBit, decodeJws, signJws, CREDENTIAL_TYP, CONFIRMATION_TYP, STATEMENT_TYP, createStatement, importJwk } from '../packages/verify/src/index.js';

// One case per line: the file stays readable and well under its size limit.
const description = 'Grant evaluation conformance vectors. context.now is in seconds; reasons are listed per grant.';
writeFileSync('spec/vectors/evaluation.json', `{\n  "description": ${JSON.stringify(description)},\n  "cases": [\n${cases.map(c => `    ${JSON.stringify(c)}`).join(',\n')}\n  ]\n}\n`);

const credentialsPath = 'spec/vectors/credentials.json';
if (existsSync(credentialsPath) && !process.argv.includes('--resign')) {
  console.log(`${credentialsPath} exists; pass --resign to regenerate signatures`);
} else {
  const ISSUER = 'https://devicebasedauth.org'; const NOW = 1795017600;
  const issuerPair = await generateKeyPair(true);
  const issuerKey = { kid: 'test-vectors-1', jwk: await crypto.subtle.exportKey('jwk', issuerPair.privateKey) };
  const signer = await issuerSigner(issuerKey);
  const devicePair = await generateKeyPair(true);
  const deviceJwk = await exportPublicJwk(devicePair.publicKey);
  const jkt = await jwkThumbprint(deviceJwk);
  const uri = `${ISSUER}/status/v1/lists/0`;
  const base = { iss: ISSUER, sub: 'dev_VECTORS0001', acct: 'acct_vectors', aud: ['hashbin.org'], cid: 'crd_VECTORS0001', jti: 'crd_VECTORS0001.1', iat: NOW, nbf: NOW, exp: NOW + 86400, cnf: { jkt }, device: { name: 'Vector laptop', kind: 'cli', key_protection: 'software' }, grants: [{ actions: ['hashbin:content:write'] }], status: { status_list: { idx: 3, uri } }, ver: 1 };
  const good = await signCredential(base, signer);
  const [h, , s] = good.split('.');
  const tampered = `${h}.${b64u(JSON.stringify({ ...base, grants: [{ actions: ['hashbin:*'] }] }))}.${s}`;
  const url = 'https://hashbin.org/api/content';
  const proof = await createProof({ privateKey: devicePair.privateKey, publicJwk: deviceJwk, method: 'POST', url, credential: good, now: NOW + 10, jti: 'vector-proof-0001' });
  const statusList = await signStatusList({ uri, bytes: setBit(setBit(new Uint8Array(1), 7), 3), issuer: ISSUER, now: NOW }, signer);
  const vectors = {
    description: 'Credential and proof conformance vectors. The issuer and device private keys are TEST-ONLY and published so other implementations can reproduce signatures.',
    issuer: ISSUER, jwks: jwksFor([issuerKey]), test_only_issuer_private_jwk: issuerKey.jwk, test_only_device_private_jwk: await crypto.subtle.exportKey('jwk', devicePair.privateKey), device_jkt: jkt,
    status_list: { uri, jwt: statusList, revoked_indexes: [3, 7] },
    credentials: [
      { name: 'valid credential', jws: good, audience: 'hashbin.org', now: NOW + 10, expected: { valid: true } },
      { name: 'wrong audience', jws: good, audience: 'cronly.org', now: NOW + 10, expected: { valid: false, code: 'wrong_audience' } },
      { name: 'expired beyond skew', jws: good, audience: 'hashbin.org', now: NOW + 86400 + 61, expected: { valid: false, code: 'expired' } },
      { name: 'within clock skew after exp', jws: good, audience: 'hashbin.org', now: NOW + 86400 + 59, expected: { valid: true } },
      { name: 'not yet valid', jws: good, audience: 'hashbin.org', now: NOW - 61, expected: { valid: false, code: 'not_yet_valid' } },
      { name: 'tampered payload', jws: tampered, audience: 'hashbin.org', now: NOW + 10, expected: { valid: false, code: 'invalid_signature' } },
      { name: 'garbage', jws: 'not-a-jws', audience: 'hashbin.org', now: NOW, expected: { valid: false, code: 'invalid_format' } }
    ],
    proofs: [
      { name: 'valid proof', proof, method: 'POST', url, credential: good, jkt, now: NOW + 10, expected: { valid: true } },
      { name: 'query string ignored in htu', proof, method: 'POST', url: `${url}?a=1`, credential: good, jkt, now: NOW + 10, expected: { valid: true } },
      { name: 'wrong method', proof, method: 'PUT', url, credential: good, jkt, now: NOW + 10, expected: { valid: false, code: 'invalid_proof' } },
      { name: 'wrong url', proof, method: 'POST', url: 'https://hashbin.org/api/other', credential: good, jkt, now: NOW + 10, expected: { valid: false, code: 'invalid_proof' } },
      { name: 'other credential', proof, method: 'POST', url, credential: tampered, jkt, now: NOW + 10, expected: { valid: false, code: 'invalid_proof' } },
      { name: 'other key', proof, method: 'POST', url, credential: good, jkt: 'AAAA', now: NOW + 10, expected: { valid: false, code: 'key_mismatch' } },
      { name: 'too old', proof, method: 'POST', url, credential: good, jkt, now: NOW + 10 + 121, expected: { valid: false, code: 'stale_proof' } }
    ]
  };
  writeFileSync(credentialsPath, JSON.stringify(vectors, null, 2) + '\n');
}

// Vectors added after the first signing are signed with the published TEST-ONLY issuer key and
// appended, so existing signatures stay frozen.
const frozen = JSON.parse(readFileSync(credentialsPath, 'utf8'));
const { payload: validPayload } = decodeJws(frozen.credentials.find(c => c.name === 'valid credential').jws);
const appendSigner = await issuerSigner({ kid: frozen.jwks.keys[0].kid, jwk: frozen.test_only_issuer_private_jwk });
const appended = [
  ['status index above 2^31-1', { ...validPayload, status: { status_list: { ...validPayload.status.status_list, idx: 2 ** 32 + 3 } } }, { valid: false, code: 'invalid_claims' }],
  ['status index 2^31-1 is allowed', { ...validPayload, status: { status_list: { ...validPayload.status.status_list, idx: 2 ** 31 - 1 } } }, { valid: true }]
];
let added = 0;
for (const [name, payload, expected] of appended) {
  if (frozen.credentials.some(c => c.name === name)) continue;
  frozen.credentials.push({ name, jws: await signJws({ typ: CREDENTIAL_TYP, kid: appendSigner.kid }, payload, appendSigner.key), audience: 'hashbin.org', now: validPayload.nbf + 10, expected });
  added++;
}

// A service record has no device key; old verifiers still apply its read-only grants.
if (!frozen.credentials.some(c => c.name === 'joined-view service access token')) {
  const { cnf: _key, ...base } = validPayload;
  const payload = { ...base, exp: base.iat + 300, svc: 'joined-view', device: { name: 'devicebasedauth.org joined view', kind: 'service' }, grants: [{ actions: ['hashbin:balance:read'] }] };
  frozen.credentials.push({ name: 'joined-view service access token', typ: 'access', jws: await signJws({ typ: 'dba-access+jwt', kid: appendSigner.kid }, payload, appendSigner.key), audience: 'hashbin.org', now: base.iat + 10, expected: { valid: true } });
  added++;
}

// Connector tokens (spec/credential.md §6d): typ at+jwt, svc "connector", one audience, a client_id.
// A verifier takes them only when asked (typ "connector"); "any" means device or access.
if (!frozen.credentials.some(c => c.name === 'connector token')) {
  const { cnf: _key, ...base } = validPayload;
  const payload = { ...base, aud: ['hashbin.org'], jti: 'ctk_vector0001', exp: base.iat + 3600, svc: 'connector', client_id: 'https://claude.ai/oauth/claude-code-client-metadata', device: { name: 'Claude', kind: 'connector' }, grants: [{ actions: ['hashbin:pastes:read'] }] };
  const sign = (p, typ = 'at+jwt') => signJws({ typ, kid: appendSigner.kid }, p, appendSigner.key);
  const { client_id: _client, ...noClient } = payload;
  const at = { audience: 'hashbin.org', now: base.iat + 10 };
  frozen.credentials.push(
    { name: 'connector token', typ: 'connector', jws: await sign(payload), ...at, expected: { valid: true } },
    { name: 'connector token refused as any', typ: 'any', jws: await sign(payload), ...at, expected: { valid: false, code: 'wrong_type' } },
    { name: 'connector token with two audiences', typ: 'connector', jws: await sign({ ...payload, aud: ['hashbin.org', 'cronly.org'] }), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'connector token without svc connector', typ: 'connector', jws: await sign({ ...payload, svc: 'joined-view' }), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'connector token without client_id', typ: 'connector', jws: await sign(noClient), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'access token presented as connector', typ: 'connector', jws: await sign(payload, 'dba-access+jwt'), ...at, expected: { valid: false, code: 'wrong_type' } }
  );
  added += 6;
}

// Workload credentials (spec/credential.md §6c): ordinary credentials whose `wl` claim records what
// a GitHub Actions run proved; `workload` is what isWorkload / is_workload / IsWorkload answer
// (sites may refuse them for actions they reserve for people).
if (!frozen.credentials.some(c => c.name === 'workload credential (GitHub Actions)')) {
  const wl = { policy: 'wtp_VECTOR000000001', github: { repository_id: '123456', repository_owner_id: '654321', repository: 'acme/site', ref: 'refs/heads/main', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3', run_id: '42', run_attempt: '1', workflow_ref: 'acme/site/.github/workflows/publish.yml@refs/heads/main', event_name: 'push', actor_id: '583231', runner_environment: 'github-hosted' } };
  const device = { name: 'GitHub Actions acme/site run 42', kind: 'workload', key_protection: 'software' };
  const { cnf: _key, ...bearer } = validPayload;
  const at = { audience: 'hashbin.org', now: validPayload.nbf + 10 };
  frozen.credentials.push(
    { name: 'workload credential (GitHub Actions)', jws: await signJws({ typ: CREDENTIAL_TYP, kid: appendSigner.kid }, { ...validPayload, device, wl }, appendSigner.key), ...at, expected: { valid: true }, workload: true },
    { name: 'workload bearer access token', typ: 'access', jws: await signJws({ typ: 'dba-access+jwt', kid: appendSigner.kid }, { ...bearer, exp: bearer.iat + 300, device, wl }, appendSigner.key), ...at, expected: { valid: true }, workload: true },
    { name: 'a device credential is not a workload', jws: frozen.credentials.find(c => c.name === 'valid credential').jws, ...at, now: frozen.credentials.find(c => c.name === 'valid credential').now, expected: { valid: true }, workload: false }
  );
  added += 3;
}

if (!frozen.credentials.some(c => c.name === 'workload credential (Google service account)')) {
  const wl = { policy: 'wtp_VECTOR000000002', google: { sub: '108234567890123456789', email: 'publisher@acme-prod.iam.gserviceaccount.com' } };
  frozen.credentials.push({ name: 'workload credential (Google service account)', jws: await signJws({ typ: CREDENTIAL_TYP, kid: appendSigner.kid }, { ...validPayload, device: { name: 'Google Cloud publisher@acme-prod', kind: 'workload', key_protection: 'software' }, wl }, appendSigner.key), audience: 'hashbin.org', now: validPayload.nbf + 10, expected: { valid: true }, workload: true });
  added += 1;
}

// Subject claims (spec/credential.md §3b): present if and only if a grant asks with require.subject.
if (!frozen.credentials.some(c => c.name === 'subject claim asked for')) {
  const asking = { ...validPayload, grants: [{ actions: ['hashbin:content:write'], require: { subject: ['github'] } }] };
  const claim = { instance: 'github.com', id: '583231', login: 'octocat' };
  const sign = p => signJws({ typ: CREDENTIAL_TYP, kid: appendSigner.kid }, p, appendSigner.key);
  const at = { audience: 'hashbin.org', now: validPayload.nbf + 10 };
  frozen.credentials.push(
    { name: 'subject claim asked for', jws: await sign({ ...asking, sub_github: claim }), ...at, expected: { valid: true } },
    { name: 'subject claim asked for but missing', jws: await sign(asking), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'subject claim no grant asks for', jws: await sign({ ...validPayload, sub_github: claim }), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'subject claim without id', jws: await sign({ ...asking, sub_github: { instance: 'github.com', login: 'octocat' } }), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'subject claim with a numeric id', jws: await sign({ ...asking, sub_github: { ...claim, id: 583231 } }), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'subject claim with an over-long member', jws: await sign({ ...asking, sub_github: { ...claim, login: 'x'.repeat(256) } }), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'subject claim with too many members', jws: await sign({ ...asking, sub_github: { ...claim, a: '1', b: '2', c: '3', d: '4', e: '5', f: '6' } }), ...at, expected: { valid: false, code: 'invalid_claims' } },
    { name: 'unknown sub_ claims are ignored', jws: await sign({ ...validPayload, sub_gitlab: claim }), ...at, expected: { valid: true } }
  );
  added += 8;
}

// A gate entry may wait up to a week (webhook gates, FK3), which needs vocabulary 2.
if (!frozen.credentials.some(c => c.name === 'week-long gate wait with ver 2')) {
  const grants = [{ actions: ['hashbin:content:write'], require: { gates: [{ any: ['gate_VAULTHOOK1'], timeout_s: 604800, on_timeout: 'deny' }] } }];
  const sign = p => signJws({ typ: CREDENTIAL_TYP, kid: appendSigner.kid }, p, appendSigner.key);
  const at = { audience: 'hashbin.org', now: validPayload.nbf + 10 };
  frozen.credentials.push(
    { name: 'week-long gate wait with ver 2', jws: await sign({ ...validPayload, grants, ver: 2 }), ...at, expected: { valid: true } },
    { name: 'week-long gate wait with ver 1', jws: await sign({ ...validPayload, grants, ver: 1 }), ...at, expected: { valid: false, code: 'invalid_claims' } }
  );
  added += 2;
}

// A polygon area (spec/evaluation.md §3.4) needs vocabulary 2.
if (!frozen.credentials.some(c => c.name === 'polygon area with ver 2')) {
  const grants = [{ actions: ['hashbin:content:write'], where: { source: 'network', areas: [{ polygon: [{ lat: 38.4, lon: -90.6 }, { lat: 38.4, lon: -90 }, { lat: 38.9, lon: -90 }] }] } }];
  const sign = p => signJws({ typ: CREDENTIAL_TYP, kid: appendSigner.kid }, p, appendSigner.key);
  const at = { audience: 'hashbin.org', now: validPayload.nbf + 10 };
  frozen.credentials.push(
    { name: 'polygon area with ver 2', jws: await sign({ ...validPayload, grants, ver: 2 }), ...at, expected: { valid: true } },
    { name: 'polygon area with ver 1', jws: await sign({ ...validPayload, grants, ver: 1 }), ...at, expected: { valid: false, code: 'invalid_claims' } }
  );
  added += 2;
}

// Named area and hours lists (spec/credential.md §7b) need vocabulary 2.
if (!frozen.credentials.some(c => c.name === 'named hours list with ver 2')) {
  const grants = [{ actions: ['hashbin:content:write'], when: { lists: [{ id: 'hrl_OPENING01', uri: 'https://status.devicebasedauth.org/v1/hours/hrl_OPENING01' }] } }];
  const sign = p => signJws({ typ: CREDENTIAL_TYP, kid: appendSigner.kid }, p, appendSigner.key);
  const at = { audience: 'hashbin.org', now: validPayload.nbf + 10 };
  frozen.credentials.push(
    { name: 'named hours list with ver 2', jws: await sign({ ...validPayload, grants, ver: 2 }), ...at, expected: { valid: true } },
    { name: 'named hours list with ver 1', jws: await sign({ ...validPayload, grants, ver: 1 }), ...at, expected: { valid: false, code: 'invalid_claims' } }
  );
  added += 2;
}

// Confirmations (spec/credential.md §9) for the valid credential. Checked against that credential's
// payload; time is the evaluator's job (evaluation vectors), so these test only signature and binding.
if (!frozen.confirmations) {
  const c = validPayload;
  const claims = { iss: c.iss, sub: c.sub, aud: c.aud, cid: c.cid, cnf: { jkt: c.cnf.jkt }, iat: c.iat + 5, exp: c.iat + 5 + 28800, gates: [{ kind: 'dba-device', by: 'answer' }], by_timeout: false };
  const sign = (payload, typ = CONFIRMATION_TYP) => signJws({ typ, kid: appendSigner.kid }, payload, appendSigner.key);
  const good = await sign(claims);
  const [h, , sig] = good.split('.');
  frozen.confirmations = [
    ['valid confirmation', good, { valid: true }],
    ['confirmation for another credential', await sign({ ...claims, cid: 'crd_OTHER00001' }), { valid: false, code: 'wrong_credential' }],
    ['confirmation for another device', await sign({ ...claims, sub: 'dev_OTHER00001' }), { valid: false, code: 'wrong_credential' }],
    ['confirmation for another key', await sign({ ...claims, cnf: { jkt: 'AAAA' } }), { valid: false, code: 'key_mismatch' }],
    ['confirmation with a tampered payload', `${h}.${b64u(JSON.stringify({ ...claims, exp: claims.exp + 86400 }))}.${sig}`, { valid: false, code: 'invalid_signature' }],
    ['credential presented as a confirmation', frozen.credentials.find(v => v.name === 'valid credential').jws, { valid: false, code: 'wrong_type' }],
    ['confirmation without by_timeout', await sign({ ...claims, by_timeout: undefined }), { valid: false, code: 'invalid_claims' }],
    ['confirmation with exp before iat', await sign({ ...claims, exp: claims.iat }), { valid: false, code: 'invalid_claims' }],
    ['confirmation from another issuer', await sign({ ...claims, iss: 'https://example.com' }), { valid: false, code: 'wrong_issuer' }],
    ['confirmation for another audience', await sign({ ...claims, aud: ['cronly.org'] }), { valid: false, code: 'wrong_audience' }]
  ].map(([name, jws, expected]) => ({ name, jws, audience: 'hashbin.org', expected }));
  added += frozen.confirmations.length;
}
// Device statements (spec/credential.md §10), signed with the published TEST-ONLY device key. Each
// is checked against the valid credential's payload with its aud replaced by credential_aud.
if (!frozen.statements) {
  const c = validPayload; const now = c.iat + 100;
  const deviceKey = await importJwk(frozen.test_only_device_private_jwk, 'sign');
  const devicePublic = { kty: 'EC', crv: 'P-256', x: frozen.test_only_device_private_jwk.x, y: frozen.test_only_device_private_jwk.y };
  const credential = { ...c, aud: ['hashbin.org', 'notjustme.us'] };
  const payload = { typ: 'notjustme-approval/1', request: 'n4bQgNhMhb5Y2yTbJ2nGd3l3tq1OaZQFiEJtEExvhZs', answer: 'approve', jti: 'vector-statement-0001' };
  const good = await createStatement({ privateKey: deviceKey, publicJwk: devicePublic, credential, aud: 'notjustme.us', payload, now });
  const raw = (header, claims) => signJws({ typ: STATEMENT_TYP, cid: c.cid, jwk: devicePublic, ...header }, claims, deviceKey);
  const otherKey = await generateKeyPair(true);
  const otherPublic = await exportPublicJwk(otherKey.publicKey);
  const [h, , sig] = good.split('.');
  const at = { credential_aud: credential.aud, audience: 'notjustme.us', now, max_age_s: 300 };
  frozen.statements = [
    ['valid statement', good, {}, { valid: true }],
    ['statement within the age window and clock skew', good, { now: now + 359 }, { valid: true }],
    ['statement with a longer max age', good, { now: now + 3600, max_age_s: 3600 }, { valid: true }],
    ['statement too old', good, { now: now + 361 }, { valid: false, code: 'stale_statement' }],
    ['statement from the future', good, { now: now - 61 }, { valid: false, code: 'stale_statement' }],
    ['statement for another audience', good, { audience: 'hashbin.org' }, { valid: false, code: 'wrong_audience' }],
    ['statement for an audience the credential lacks', good, { credential_aud: ['hashbin.org'] }, { valid: false, code: 'wrong_audience' }],
    ['statement naming another credential', await raw({ cid: 'crd_OTHER00001' }, { ...payload, aud: 'notjustme.us', iat: now }), {}, { valid: false, code: 'wrong_credential' }],
    ['statement signed by another key', await signJws({ typ: STATEMENT_TYP, cid: c.cid, jwk: otherPublic }, { ...payload, aud: 'notjustme.us', iat: now }, otherKey.privateKey), {}, { valid: false, code: 'key_mismatch' }],
    ['statement with a tampered payload', `${h}.${b64u(JSON.stringify({ ...payload, answer: 'deny', aud: 'notjustme.us', iat: now }))}.${sig}`, {}, { valid: false, code: 'invalid_signature' }],
    ['statement with another typ', await raw({ typ: 'dpop+jwt' }, { ...payload, aud: 'notjustme.us', iat: now }), {}, { valid: false, code: 'wrong_type' }],
    ['statement without a jwk', await signJws({ typ: STATEMENT_TYP, cid: c.cid }, { ...payload, aud: 'notjustme.us', iat: now }, deviceKey), {}, { valid: false, code: 'invalid_statement' }],
    ['statement with aud as a list', await raw({}, { ...payload, aud: ['notjustme.us'], iat: now }), {}, { valid: false, code: 'invalid_statement' }],
    ['statement without iat', await raw({}, { ...payload, aud: 'notjustme.us' }), {}, { valid: false, code: 'invalid_statement' }],
    ['credential presented as a statement', frozen.credentials.find(v => v.name === 'valid credential').jws, {}, { valid: false, code: 'wrong_type' }],
    ['garbage statement', 'not-a-jws', {}, { valid: false, code: 'invalid_format' }]
  ].map(([name, jws, extra, expected]) => ({ name, jws, ...at, ...extra, expected }));
  added += frozen.statements.length;
}
if (added) writeFileSync(credentialsPath, JSON.stringify(frozen, null, 2) + '\n');
console.log(`wrote ${cases.length} evaluation cases; appended ${added} credential vectors`);
