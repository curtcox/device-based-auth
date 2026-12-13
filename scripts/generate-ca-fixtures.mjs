#!/usr/bin/env node
// Writes test-utils/fixtures/customer-ca.json: customer PKIs (made with openssl) that sign CSRs
// made by src/services/customer-ca.js, good and bad, for src/services/customer-ca.test.js
// (task B6 CA1). Needs openssl 3.4+ on PATH. TEST-ONLY keys; regenerate with
// `node scripts/generate-ca-fixtures.mjs`. Tests use the recorded `now`, so nothing expires.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeCaKey, caCsr } from '../src/services/customer-ca.js';

const dir = mkdtempSync(join(tmpdir(), 'dba-ca-'));
const f = name => join(dir, name);
const ssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const read = name => readFileSync(f(name), 'utf8');
const ext = (name, lines) => { writeFileSync(f(`${name}.ext`), `[v3]\n${lines.join('\n')}\n`); return f(`${name}.ext`); };
const CA_EXT = ['basicConstraints=critical,CA:TRUE,pathlen:0', 'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash', 'authorityKeyIdentifier=keyid'];

function root(name, keyArgs, digest = 'sha256', extra = ['basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash']) {
  ssl('genpkey', ...keyArgs, '-out', f(`${name}.key`));
  ssl('req', '-new', '-x509', `-${digest}`, '-key', f(`${name}.key`), '-subj', `/O=Example Fleet/CN=${name}`, '-days', '3650', '-out', f(`${name}.pem`), '-extensions', 'v3', '-config', ext(`${name}-self`, extra));
  return name;
}
/** Sign a CSR (file) with a parent, applying extension lines. */
function sign(csrFile, parent, out, lines, { digest = 'sha256', days = '365' } = {}) {
  ssl('x509', '-req', `-${digest}`, '-in', csrFile, '-CA', f(`${parent}.pem`), '-CAkey', f(`${parent}.key`), '-set_serial', String(Date.now() % 1e9 + Math.floor(Math.random() * 1e6)), '-days', days, '-extfile', ext(out, lines), '-extensions', 'v3', '-out', f(`${out}.pem`));
  return read(`${out}.pem`);
}

const EC = ['-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-384'];
const RSA = ['-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'];
root('ec-root', EC); root('rsa-root', RSA); root('sha1-root', RSA, 'sha1');
// A two-level PKI: root → policy CA (pathlen 1, or 0 for the bad case) → DBA's CA.
root('deep-root', EC);
ssl('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', f('policy.key'), '-subj', '/O=Example Fleet/CN=Policy CA', '-out', f('policy.csr'));
sign(f('policy.csr'), 'deep-root', 'policy', ['basicConstraints=critical,CA:TRUE,pathlen:1', 'keyUsage=critical,keyCertSign']);
sign(f('policy.csr'), 'deep-root', 'policy0', ['basicConstraints=critical,CA:TRUE,pathlen:0', 'keyUsage=critical,keyCertSign']);
writeFileSync(f('policy0.key'), read('policy.key'));

const ca = await makeCaKey();
const csr = await caCsr({ publicJwk: ca.publicJwk, privateKey: ca.privateKey, cn: 'Example Fleet devices (DBA)', o: 'Example Fleet' });
writeFileSync(f('dba.csr'), csr.pem);
ssl('req', '-in', f('dba.csr'), '-noout', '-verify'); // openssl accepts the CSR and its signature
const other = await makeCaKey();
writeFileSync(f('other.csr'), (await caCsr({ publicJwk: other.publicJwk, privateKey: other.privateKey, cn: 'Someone else' })).pem);

const csrFile = f('dba.csr');
const cases = [];
const add = (name, chain, expected) => cases.push({ name, chain, expected });
add('EC root, chain with root', sign(csrFile, 'ec-root', 'a', CA_EXT) + read('ec-root.pem'), { ok: true, certs: 2 });
add('EC root, CA certificate alone (anchor not uploaded)', read('a.pem'), { ok: true, certs: 1 });
add('RSA root', sign(csrFile, 'rsa-root', 'b', CA_EXT) + read('rsa-root.pem'), { ok: true, certs: 2 });
add('two levels under a policy CA with pathlen 1', sign(csrFile, 'policy', 'c', CA_EXT) + read('policy.pem') + read('deep-root.pem'), { ok: true, certs: 3 });
add('extKeyUsage clientAuth is fine', sign(csrFile, 'ec-root', 'd', [...CA_EXT, 'extendedKeyUsage=clientAuth']) + read('ec-root.pem'), { ok: true, certs: 2 });
add('DNS name constraints do not touch device certificates', sign(csrFile, 'ec-root', 'e', [...CA_EXT, 'nameConstraints=critical,permitted;DNS:.fleet.example']) + read('ec-root.pem'), { ok: true, certs: 2 });
add('policy CA with pathlen 0 cannot have a CA below it', sign(csrFile, 'policy0', 'g', CA_EXT) + read('policy0.pem') + read('deep-root.pem'), { ok: false, check: 'constraints' });
add('not a CA certificate', sign(csrFile, 'ec-root', 'h', ['basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature']) + read('ec-root.pem'), { ok: false, check: 'constraints' });
add('no basicConstraints', sign(csrFile, 'ec-root', 'i', ['keyUsage=critical,keyCertSign']) + read('ec-root.pem'), { ok: false, check: 'constraints' });
add('keyUsage without keyCertSign', sign(csrFile, 'ec-root', 'j', ['basicConstraints=critical,CA:TRUE', 'keyUsage=critical,digitalSignature']) + read('ec-root.pem'), { ok: false, check: 'constraints' });
add('extKeyUsage serverAuth only', sign(csrFile, 'ec-root', 'k', [...CA_EXT, 'extendedKeyUsage=serverAuth']) + read('ec-root.pem'), { ok: false, check: 'constraints' });
add('URI name constraints', sign(csrFile, 'ec-root', 'l', [...CA_EXT, 'nameConstraints=critical,permitted;URI:.fleet.example']) + read('ec-root.pem'), { ok: false, check: 'name_constraints' });
add('another key\'s certificate', sign(f('other.csr'), 'ec-root', 'm', CA_EXT) + read('ec-root.pem'), { ok: false, check: 'key' });
add('parents in the wrong order', sign(csrFile, 'policy', 'n', CA_EXT) + read('deep-root.pem') + read('policy.pem'), { ok: false, check: 'signature' });
add('signed by another root than the one given', sign(csrFile, 'ec-root', 'o', CA_EXT) + read('rsa-root.pem'), { ok: false, check: 'signature' });
add('SHA-1 signatures are refused', sign(csrFile, 'sha1-root', 'p', CA_EXT, { digest: 'sha1' }) + read('sha1-root.pem'), { ok: false, check: 'signature' });
add('valid for less than another day', sign(csrFile, 'ec-root', 'q', CA_EXT, { days: '1' }), { ok: false, check: 'validity' });
add('not PEM', 'hello', { ok: false, check: 'format' });

const out = 'test-utils/fixtures/customer-ca.json';
mkdirSync('test-utils/fixtures', { recursive: true });
writeFileSync(out, JSON.stringify({
  description: 'TEST-ONLY customer PKIs signing a CA key made by src/services/customer-ca.js (scripts/generate-ca-fixtures.mjs). Check at `now` (ms).',
  now: Date.now() + 3600000, public_jwk: ca.publicJwk, csr: csr.pem, cases
}, null, 2) + '\n');
console.log(`wrote ${cases.length} cases to ${out}`);
