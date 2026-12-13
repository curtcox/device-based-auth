// mTLS with your own PKI (task B6): devicebasedauth.org issues device client certificates that
// chain to *your* root, so a broker, load balancer or Cloudflare API Shield that trusts only your
// root accepts your approved devices, and nobody else's.
//
//   DBA_ORIGIN=http://localhost:8787 DBA_API_KEY=dbak_… node docs/samples/customer-ca.mjs
//
// Needs openssl 3+ (your PKI's side). The account side uses an API key with certificates:write
// (or, against a local server, LocalDev auth as the account that approves the device).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createServer, connect } from 'node:tls';
import { createPrivateKey } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportPublicJwk, signJws, createProof } from '@devicebasedauth/verify';

const origin = process.env.DBA_ORIGIN || 'http://localhost:8787';
const auth = process.env.DBA_API_KEY ? `ApiKey ${process.env.DBA_API_KEY}` : `LocalDev ${process.env.DBA_SAMPLE_OWNER || 'sample-owner'}`;
async function api(method, path, body, headers = { Authorization: auth }) {
  const response = await fetch(`${origin}${path}`, { method, headers: { ...headers, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  return { status: response.status, data };
}
const ok = async (...args) => { const { status, data } = await api(...args); assert.equal(status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(data)}`); return data; };
const dir = mkdtempSync(join(tmpdir(), 'dba-customer-ca-'));
const file = name => join(dir, name);
const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

try {
  // 1. Your PKI, once: a root (in real life it already exists and stays offline).
  openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'root.key', '-out', 'root.crt', '-days', '30', '-subj', '/CN=Example Fleet Root',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');

  // 2. devicebasedauth.org makes the issuing CA's key and answers a CSR; its key never leaves.
  const ca = await ok('POST', '/api/v1/cas', { label: 'Example Fleet', audiences: ['hashbin.org'] });
  console.log(`CA ${ca.id} is ${ca.state}; signing its CSR with our root`);
  writeFileSync(file('ca.csr'), ca.csr);

  // 3. Your root signs it as a CA that may sign only end-entity certificates (pathlen 0, from the CSR).
  openssl('x509', '-req', '-in', 'ca.csr', '-CA', 'root.crt', '-CAkey', 'root.key', '-days', '7', '-copy_extensions', 'copy', '-out', 'ca.crt');
  const chain = readFileSync(file('ca.crt'), 'utf8') + readFileSync(file('root.crt'), 'utf8');
  const active = await ok('PUT', `/api/v1/cas/${ca.id}/certificate`, { chain });
  console.log(`CA ${active.id} is ${active.state}: ${active.chain.map(c => c.subject).join(' <- ')}`);

  // A chain that is not for the CA's key is refused (and costs nothing).
  const wrong = await api('PUT', `/api/v1/cas/${ca.id}/certificate`, { chain: readFileSync(file('root.crt'), 'utf8') });
  console.log(`refused root.crt as the CA certificate: ${wrong.status} ${wrong.data.code} (${wrong.data.check})`);

  // 4. A device for a registered audience (here hashbin.org; your broker's own audience in real life),
  // approved by the account owner, gets a certificate under the CA: the CA issues only for that audience.
  // An extractable key here, because the TLS stack below needs it as PEM.
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = await exportPublicJwk(pair.publicKey);
  const request = await signJws({ typ: 'dba-enroll+jwt', jwk: publicJwk }, { iat: Math.floor(Date.now() / 1000), aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], device: { name: 'customer-ca sample', kind: 'server' } }, pair.privateKey);
  const started = await ok('POST', '/api/v1/enrollments', { request }, {});
  console.log(`Approve this device: ${started.approval_url}`);
  const pollPath = new URL(started.poll_url).pathname + new URL(started.poll_url).search;
  let credential;
  while (!credential) {
    const poll = await ok('GET', pollPath, undefined, {});
    if (poll.status === 'approved') credential = poll.credential;
    else if (poll.status !== 'pending') throw new Error(`Enrollment ${poll.status}`);
    else await new Promise(resolve => setTimeout(resolve, poll.interval * 1000));
  }
  // The device's request: its credential and a DPoP proof; a fresh account object may first ask
  // for a nonce (401 use_dpop_nonce), answered with a new proof that carries it.
  const url = `${origin}/api/v1/certificate`;
  const ask = async nonce => api('POST', '/api/v1/certificate', { ca: ca.id, lifetime_seconds: 3600 },
    { Authorization: `DBA ${credential}`, DPoP: await createProof({ privateKey: pair.privateKey, publicJwk, method: 'POST', url, credential, nonce }) });
  let answer = await ask();
  if (answer.data.code === 'use_dpop_nonce') answer = await ask(answer.data.dpop_nonce);
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  const issued = answer.data;
  writeFileSync(file('device.crt'), issued.certificate);
  writeFileSync(file('chain.pem'), issued.chain_pem);
  writeFileSync(file('device.key'), createPrivateKey({ key: await crypto.subtle.exportKey('jwk', pair.privateKey), format: 'jwk' }).export({ type: 'pkcs8', format: 'pem' }));
  console.log(`openssl: ${openssl('verify', '-x509_strict', '-purpose', 'sslclient', '-CAfile', 'root.crt', '-untrusted', 'chain.pem', 'device.crt').trim().replace(dir + '/', '')}`);

  // 5. An mTLS server that trusts only your root accepts the device (it presents its certificate,
  // then the CA certificate); the account id it reads from the certificate says whose device it is.
  // The server's own certificate comes from your PKI too.
  openssl('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'extendedKeyUsage=serverAuth', '-addext', 'keyUsage=critical,digitalSignature');
  openssl('x509', '-req', '-in', 'server.csr', '-CA', 'root.crt', '-CAkey', 'root.key', '-days', '1', '-copy_extensions', 'copy', '-out', 'server.crt');
  const server = createServer({
    key: readFileSync(file('server.key')), cert: readFileSync(file('server.crt')), ca: readFileSync(file('root.crt')), requestCert: true, rejectUnauthorized: true
  }, socket => { const peer = socket.getPeerCertificate(); socket.end(`hello ${peer.subject.CN} (${peer.subjectaltname.split(', ').find(uri => uri.includes(':account:'))})\n`); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const greeting = await new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: server.address().port, key: readFileSync(file('device.key')), cert: issued.certificate + readFileSync(file('ca.crt'), 'utf8'), ca: readFileSync(file('root.crt')) }, () => {
      let text = ''; socket.on('data', chunk => { text += chunk; }); socket.on('end', () => resolve(text.trim()));
    });
    socket.on('error', reject);
  });
  server.close();
  console.log(`mTLS server trusting only our root: ${greeting}`);
  await ok('DELETE', `/api/v1/cas/${ca.id}`);
  console.log('ok customer CA: CSR signed by our root, device certificate accepted over mTLS');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
