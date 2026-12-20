// Run every docs sample against a fresh local server (`npm run test:samples`).
//
// Starts `wrangler dev` in local mode on port 8788 with its own storage directory, funds the
// account "sample-owner", then runs each sample. Samples print the approval link a real user
// would open; this harness approves it as sample-owner (LocalDev auth, local mode only), so the
// samples themselves contain no test hooks. Each sample must exit 0 and print what it promises.
//
// A sample whose toolchain is missing (python3 with cryptography + requests, go, a JDK; swtpm and
// tpm2-tools for the TPM sample; Swift for the iOS sample) is skipped, unless DBA_SAMPLES_STRICT=1,
// when it fails. A sample for another operating system (iOS needs macOS) is always skipped; CI runs
// it in its own job with DBA_SAMPLES_ONLY=ios (a comma-separated list of sample names).
// os-keychain.sh writes to this machine's real keychain, so it runs only with DBA_SAMPLES_OS_KEYCHAIN=1
// (CI gives it a throwaway keychain on macOS and a GNOME Keyring on a private D-Bus on Linux).
//
// The TPM sample runs on a software TPM whose EK certificate comes from a throwaway CA made here;
// the server trusts that CA through TPM_EK_TEST_CA, which only a local server reads.
import { spawn, spawnSync } from 'node:child_process';
import { startFakeTally, tallyVars } from './fake-tally-server.mjs';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enrollDevice, signedRequest } from '../docs/samples/device.mjs';
import { startSampleVendors } from './sample-vendors.mjs';
import { addressSamples } from './samples-address.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.DBA_SAMPLES_PORT || 8788);
const ORIGIN = `http://localhost:${PORT}`;
const OWNER = 'sample-owner';
const STRICT = process.env.DBA_SAMPLES_STRICT === '1';
const ONLY = process.env.DBA_SAMPLES_ONLY ? process.env.DBA_SAMPLES_ONLY.split(',').map(name => name.trim()) : null;
const PLATFORMS = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
const SAMPLE_TIMEOUT_MS = 120_000;
const APPROVAL_LINK = /\/approve\.html#(enr_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g;

const has = (command, args) => spawnSync(command, args, { stdio: 'ignore' }).status === 0;
const TPM_TOOLS = ['swtpm', 'swtpm_setup', 'swtpm_localca', 'tpm2_createek', 'tpm2_activatecredential', 'jq', 'openssl'];
const hasTpmTools = () => TPM_TOOLS.every(tool => has('sh', ['-c', `command -v ${tool}`]));
let tpmCaDir = null;
/** Fake GitHub, Google and Microsoft endpoints (scripts/sample-vendors.mjs); the server reaches them through LOCAL_VENDOR_ORIGIN. */
let vendors = null; let tally = null;

/**
 * Each sample: a command to run (or an in-process function), the toolchain it needs, and the
 * output that shows it worked. Output patterns are checked against stdout + stderr.
 */
const SAMPLES = [
  { name: 'app-manifest.mjs', command: ['node', 'docs/samples/app-manifest.mjs'], expect: [/^ok composite app consent, budget checks and grouped revocation$/m] },
  { name: 'joined.mjs', command: ['node', 'docs/samples/joined.mjs'], expect: [/^ok joined balances, scoped read and revocation$/m] },
  { name: 'firebase-oidc.mjs', command: ['node', 'docs/samples/firebase-oidc.mjs'], expect: [/^ok firebase oidc code flow, jwks verification and userinfo$/m] },
  {
    name: 'enroll-and-call.sh', command: ['bash', 'docs/samples/enroll-and-call.sh'],
    expect: [/^Approved\. Saved the credential\./m, /^Authorization: DBA ey[\w-]+\.[\w-]+\.[\w-]+$/m, /^DPoP: ey[\w-]+\.[\w-]+\.[\w-]+$/m, /"kind":"device"/, /^Type: +dba-access\+jwt$/m, /^Verdict: +valid$/m]
  },
  {
    // An account made by paying, with no sign-in provider (task B9); the local server takes no card.
    name: 'signup-and-recover.sh', command: ['bash', 'docs/samples/signup-and-recover.sh'],
    expect: [/^Account acct_[0-9A-Z]{26} created; this machine is its first device\./m, /^Recovery sheet for account acct_[0-9A-Z]{26}/m, /"account":"acct_[0-9A-Z]{26}"/, /"balance_microdollars":\d+/, /^Recovered account acct_[0-9A-Z]{26} onto this machine \(9 recovery codes left\)/m, /"kind":"device"/]
  },
  {
    // A hosted agent with an agent key: 30 days, a monthly cap, the gateway only (task B17 VX9).
    name: 'agent-key.sh', command: ['bash', 'docs/samples/agent-key.sh'],
    expect: [/^Agent key for http:\/\/localhost:\d+\/mcp\/all, cap \d+ µ\$ a month$/m, /^Tools enabled for Codex: \d+$/m, /^Site token for https:\/\/cronly\.org\/mcp, 3600 s$/m, /^Tools: explain_setup .*cronly_run_job/m, /^Refused: .*"code":"agent_key_cap_reached"/m]
  },
  {
    name: 'device-sign-in.mjs', command: ['node', 'docs/samples/device-sign-in.mjs'],
    expect: [/^laptop: signed in as pds_[\w-]{43}\nlaptop again: the same user\ndesktop, let in by the same account: another user\nphone: refused: forbidden$/m]
  },
  {
    name: 'device-to-device/portal-example.mjs', command: ['node', 'docs/samples/device-to-device/portal-example.mjs'],
    expect: [/^Alice let in Bob's laptop\nBob granting it himself: grantor_not_accepted\nphone signs in: forbidden\nlaptop signs in: nobody_asked\nphone asks for the laptop: let in\nthe relay repeats it: replayed_message\nlaptop meets the server: both accept\nlaptop signs in: welcome\nBob gives up the laptop's access: revoked$/m]
  },
  {
    name: 'device-to-device/menu-example.mjs', command: ['node', 'docs/samples/device-to-device/menu-example.mjs'],
    expect: [/^screen: may menu:show, from trattoria, owner not stated\nscreen shows: Page 1: antipasti\ntablet: turns to page 2\nother-tablet: forbidden\ntablet asks for the menu itself: forbidden$/m]
  },
  {
    name: 'device-peers.mjs', command: ['node', 'docs/samples/device-peers.mjs'],
    expect: [/^laptop calls portal: visitor says ok, host says ok\nstranger calls portal: visitor says ok, host says forbidden\nlaptop calls an impostor: visitor says wrong_peer\nanswered by the portal: true$/m]
  },
  {
    name: 'device-roles.mjs', command: ['node', 'docs/samples/device-roles.mjs'],
    expect: [/^add spare: role_full$/m, /^main server, laptop: LET IN\nmain server, stranger: REFUSE forbidden\nspare server, laptop: REFUSE wrong_addressee$/m]
  },
  {
    name: 'device-messages.mjs', command: ['node', 'docs/samples/device-messages.mjs'],
    expect: [/^DO {5}menu-1, page 2\nREFUSE replayed_message\nREFUSE forbidden\nREFUSE wrong_addressee$/m]
  },
  {
    name: 'verify-request.mjs', command: ['node', 'docs/samples/verify-request.mjs'],
    expect: [/^ALLOW publish: hashbin:content:write by account sample-owner/m, /^DENY {2}replayed request: 401 replayed_proof/m, /^DENY {2}delete: 403 forbidden \[\["action_not_granted"\]\]/m, /^DENY {2}anonymous: 401 credential_required/m]
  },
  {
    // A CI job with no stored secret, and Google, Azure and OIDC broker links (task B17 wave 0). The job gets
    // the environment a GitHub runner sets; the harness adds the vendor rules the sample prints.
    name: 'workload.mjs', command: ['node', 'docs/samples/workload.mjs'], env: () => vendors.runnerEnv, watch: output => vendors.apply(output),
    expect: [/^ok workload credential for sample-org\/site on refs\/heads\/main, no stored secret$/m, /^ok google link live \(a random subject was refused\), vertex token for \d+ s$/m, /^ok microsoft link live \(a random subject was refused\), foundry token for \d+ s$/m, /^ok oidc_broker link live \(a random subject was refused\), token token for \d+ s$/m]
  },
  {
    // Device client certificates under the account's own CA, accepted by an mTLS server that trusts only the owner's root (task B6).
    name: 'customer-ca.mjs', command: ['node', 'docs/samples/customer-ca.mjs'], needs: () => has('openssl', ['version']) || 'openssl 3+',
    expect: [/^CA ca_[0-9A-Z]{26} is active: CN=Example Fleet \(DBA\) <- CN=Example Fleet Root$/m, /^refused root\.crt as the CA certificate: 400 ca_chain_invalid \(key\)$/m, /^openssl: device\.crt: OK$/m, /^mTLS server trusting only our root: hello dev_\S+ \(URI:urn:devicebasedauth:account:sample-owner\)$/m, /^ok customer CA/m]
  },
  {
    // Network rules enforced offline: the address from the socket, the round trip timed (task B10 N9).
    name: 'verify-net.mjs', command: ['node', 'docs/samples/verify-net.mjs'],
    expect: [/^ALLOW write from loopback \(timed\)$/m, /^DENY {2}write from a slow device: 403 forbidden .*rtt_exceeded/m, /^DENY {2}delete from loopback: 403 forbidden .*address_not_allowed/m, /^DENY {2}delete claiming 203\.0\.113\.7: 403 forbidden .*address_not_allowed/m]
  },
  {
    // A site signing round-trip echoes, and the device's net.server check (task B10 N9).
    name: 'rtt-echo.mjs', command: ['node', 'docs/samples/rtt-echo.mjs'],
    expect: [/^ok {3}signed echo: answered within the limit$/m, /^no {3}echo of another challenge: rtt_required$/m, /^no {3}echo checked against another site's key: rtt_required$/m]
  },
  {
    // A relay in front of a service (task B10 N9): the first approval is the gateway, given its egress.
    name: 'relay.mjs', command: ['node', 'docs/samples/relay.mjs'], approveWith: index => index === 0 ? { relay: { egress: ['127.0.0.0/8'] } } : {},
    expect: [/^ALLOW through the gateway$/m, /^DENY {2}straight to the service: 403 forbidden .*route_required/m, /^DENY {2}with a hop the device signed itself: 403 forbidden .*route_invalid:hop_key_mismatch/m]
  },
  {
    // A device bound to its owner's relay (net.server.route, done/server_routes.md): the gateway is approved first, with its egress.
    name: 'server-route.mjs', command: ['node', 'docs/samples/server-route.mjs'], approveWith: index => index === 0 ? { relay: { egress: ['127.0.0.0/8'] } } : {},
    expect: [/^SEND {2}through the gateway$/m, /^HOLD {2}straight to the site: .*route_invalid:server_route_missing/m]
  },
  {
    // A staging credential limited to one audience, and dba audiences plan|apply|status (^audience-resources).
    name: 'staging-audience.sh', command: ['bash', 'docs/samples/staging-audience.sh'],
    expect: [/^ {2}→ create: register staging\.localhost \(namespace acme-staging\)$/m, /^Registered staging\.localhost for \d+ µ\$\.$/m, /^Nothing left to do\.$/m, /^refused production\.localhost$/m]
  },
  { name: 'worker-middleware.mjs', run: workerMiddleware },
  { name: 'gate-webhook.mjs', run: gateWebhook },
  { name: 'address-webhook.mjs', run: () => addressSamples(harness).node() },
  {
    name: 'address_webhook.py', run: () => addressSamples(harness).python(),
    needs: () => has('python3', ['-c', 'import cryptography, requests']) || 'python3 with cryptography and requests'
  },
  {
    name: 'gate_webhook.py', run: gateWebhookPython,
    needs: () => has('python3', ['-c', 'import cryptography, requests']) || 'python3 with cryptography and requests',
    expect: [/^\{"url": "http:\/\/localhost:\d+\/dba-gate", "public_jwk": \{"kty": "EC"/m, /^ok {3}answers a test message/m, /^ok {3}approved at once/m, /^ok {3}refused at once/m, /^ok {3}approved by a late, signed answer/m]
  },
  {
    // The owner approves the laptop (the second enrollment) with "confirm every hour with Sample phone".
    name: 'approve-from-cli.sh', command: ['bash', 'docs/samples/approve-from-cli.sh'],
    setup: async () => ({ DBA_API_KEY: (await api('POST', '/api/v1/keys', { name: 'cli sample', scopes: ['gates:read', 'gates:write'] })).secret }),
    approveWith: async index => {
      if (index !== 1) return {};
      const gate = (await api('GET', '/api/v1/gates')).items.find(g => g.label === 'Sample phone');
      return { confirm: { gates: [{ any: [gate.id], timeout_s: 120 }], every_s: 3600 } };
    },
    expect: [/^Added gate gate_\w+ \(dba-device, active\)/m, /^gate_\w+\s+dba-device\s+active\s+Sample phone \(dev_\w+\)$/m, /^gtr_\w+ {2}Sample laptop asks to confirm it is still trusted$/m,
      /^Allowed gtr_\w+: the request is now allowed\.$/m, /^Confirmed crd_\w+ until \S+ \(in 60 minutes\)\.$/m, /^DBA-Confirmation: ey/m]
  },
  {
    name: 'python_device.py', command: ['python3', 'docs/samples/python_device.py'],
    needs: () => has('python3', ['-c', 'import cryptography, requests']) || 'python3 with cryptography and requests',
    expect: [/^Approved\. Credential id: crd_\w+$/m, /^whoami: account sample-owner, device dev_\w+$/m, /^ - May "hashbin:content:write", on any resource\.$/m]
  },
  {
    name: 'android', command: ['bash', 'docs/samples/android/run.sh'],
    needs: () => has('javac', ['--version']) || 'a JDK (javac 17+)',
    expect: [/^Local channel vectors: 11 passed$/m, /^Attestation challenge: [\w-]{43}$/m, /^Approved\. Credential id: crd_\w+$/m, /^whoami: account sample-owner, device dev_\w+$/m, /^ - May "hashbin:content:write", on any resource\.$/m, /^Renewed: crd_\w+\.2$/m]
  },
  {
    name: 'ios', command: ['bash', 'docs/samples/ios/run.sh'], platform: 'darwin',
    needs: () => has('swift', ['--version']) || 'Swift 5.9+ (Xcode 15+)',
    expect: [/^Local channel vectors: 11 passed$/m, /^DbaClient type-checks for iOS \(iPhoneOS[\d.]*\.sdk\)$/m, /^Attestation challenge: [\w-]{43}$/m, /^Approved\. Credential id: crd_\w+$/m, /^whoami: account sample-owner, device dev_\w+$/m, /^ - May "hashbin:content:write", on any resource\.$/m, /^Renewed: crd_\w+\.2$/m]
  },
  {
    name: 'tpm', command: ['bash', 'docs/samples/tpm/swtpm.sh'], env: () => ({ DBA_SAMPLE_TPM_CA: tpmCaDir }),
    needs: () => (hasTpmTools() && !!tpmCaDir) || 'swtpm, swtpm-tools, tpm2-tools, jq and openssl',
    expect: [/^Attestation challenge: [\w-]{43}$/m, /^Approved\. Attested: tpm \(id:00001014\)$/m, /^whoami: account sample-owner, device dev_\w+$/m, /only with a key attested to be in secure hardware/]
  },
  {
    name: 'tpm dba-cli.sh', command: ['bash', 'docs/samples/tpm/swtpm.sh', 'dba-cli.sh'], env: () => ({ DBA_SAMPLE_TPM_CA: tpmCaDir, DBA_CLI: `node ${join(ROOT, 'packages/cli/dba.js')}` }),
    needs: () => (hasTpmTools() && !!tpmCaDir) || 'swtpm, swtpm-tools, tpm2-tools, jq and openssl',
    expect: [/^The TPM proved the key is inside it/m, /^Approved\. Saved the credential\.$/m, /^Attested: +tpm key \(tpm, TPM manufacturer id:00001014\)$/m, /key: tpm\)$/m,
      /^key\.json keeps only the TPM's blobs: \["created_at","key_protection","key_store","public_jwk","tpm_parent","tpm_private","tpm_public"\]$/m,
      /^whoami: account sample-owner, device dev_\w+$/m, /only with a key attested to be in secure hardware/]
  },
  {
    // Writes one entry to this machine's real keychain (and removes it), so it runs only when asked.
    name: 'os-keychain.sh', command: ['bash', 'docs/samples/os-keychain.sh'], optIn: 'DBA_SAMPLES_OS_KEYCHAIN',
    needs: () => (process.platform === 'darwin' ? has('sh', ['-c', 'command -v security']) : has('sh', ['-c', 'command -v secret-tool'])) || 'security (macOS) or secret-tool with a running Secret Service',
    expect: [/^Approved\. Saved the credential\.$/m, /key: os-keychain\)$/m, /^key\.json keeps no private key: \["created_at","key_protection","key_store","key_store_account","public_jwk"\]$/m,
      /^Store: (macos-keychain|secret-service); entry for the key: yes$/m, /^whoami: account sample-owner, device dev_\w+$/m,
      /^After rotation: old entry no, new entry yes$/m, /^After revoking: entry no$/m]
  },
  {
    name: 'go_verify', command: ['go', 'run', '.'], cwd: 'docs/samples/go_verify', credential: true,
    needs: () => has('go', ['version']) || 'go',
    expect: [/^Signature: valid \(issuer key local-dev-1\)$/m, /^Device: dev_\w+$/m, /^Grant 1: \{"actions":\["hashbin:content:write"\]\}$/m]
  }
];

/** POST/GET the local server as the sample owner. */
async function api(method, path, body, as = OWNER) {
  const response = await fetch(`${ORIGIN}${path}`, { method, headers: { Authorization: `LocalDev ${as}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${json.error} (${json.code})`);
  return json;
}

/** What the account owner does on the approval page. */
const approve = request => api('POST', '/api/v1/enrollments/approve', { request });
/** What sample checks kept in other modules need from this harness. */
const harness = { ORIGIN, ROOT, api: (...args) => api(...args), approve };

/** A throwaway EK CA for the TPM sample's swtpm; returns its certificate (DER, base64) or null. */
async function makeTpmCa(dir) {
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'ca.key'), '-out', join(dir, 'ca.crt'), '-subj', '/CN=DBA sample EK CA', '-days', '2',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'], { stdio: 'ignore' });
  if (made.status !== 0) return null;
  const pem = await readFile(join(dir, 'ca.crt'), 'utf8');
  return pem.replace(/-----[A-Z ]+-----|\s/g, '');
}

function startServer(persistDir, extraVars = {}) {
  const args = ['wrangler', 'dev', '--config', 'wrangler.local.toml', '--local', '--port', String(PORT), '--persist-to', persistDir,
    '--var', `APP_ORIGIN:${ORIGIN}`, '--var', `ISSUER:${ORIGIN}`, '--var', `STATUS_ORIGIN:${ORIGIN}/status`,
    ...Object.entries(extraVars).flatMap(([name, value]) => ['--var', `${name}:${value}`]), ...tallyVars(tally.port)];
  // Its own process group, so stopping it also stops workerd underneath npx and wrangler.
  const child = spawn('npx', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const log = [];
  child.stdout.on('data', d => log.push(d)); child.stderr.on('data', d => log.push(d));
  const stop = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } };
  return { child, stop, log: () => Buffer.concat(log).toString() };
}

async function waitForHealth(server, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) throw new Error(`wrangler exited (${server.child.exitCode})`);
    try { if ((await fetch(`${ORIGIN}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('wrangler did not answer /health in time');
}

/** Run one command-line sample, approving any enrollment link it prints. */
function runCommand(sample, env) {
  return new Promise(resolve => {
    const [command, ...args] = sample.command;
    const child = spawn(command, args, { cwd: join(ROOT, sample.cwd || '.'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; const approved = new Set(); const approvals = [];
    const approveTicket = async ticket => api('POST', '/api/v1/enrollments/approve', { request: ticket, ...await sample.approveWith?.(approved.size - 1) });
    const watch = data => {
      output += data;
      sample.watch?.(output);
      for (const [, ticket] of output.matchAll(APPROVAL_LINK)) {
        if (approved.has(ticket)) continue;
        approved.add(ticket);
        approvals.push(approveTicket(ticket).catch(error => { output += `\n[harness] approval failed: ${error.message}\n`; }));
      }
    };
    child.stdout.on('data', watch); child.stderr.on('data', watch);
    const timer = setTimeout(() => { output += `\n[harness] timed out after ${SAMPLE_TIMEOUT_MS / 1000}s\n`; child.kill('SIGKILL'); }, SAMPLE_TIMEOUT_MS);
    child.on('error', error => { output += `\n[harness] ${error.message}\n`; });
    child.on('close', async code => { clearTimeout(timer); await Promise.all(approvals); resolve({ code, output }); });
  });
}

/** The Worker sample runs in-process: import it and call fetch() like the runtime would. */
async function workerMiddleware() {
  const { default: worker } = await import('../docs/samples/worker-middleware.mjs');
  const env = { DBA_ISSUER: ORIGIN, DBA_AUDIENCE: 'hashbin.org' };
  const device = await enrollDevice({ origin: ORIGIN, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], name: 'worker sample', onApprovalUrl: url => approve(new URL(url).hash.slice(1)) });
  const lines = []; let ok = true;
  const expect = async (label, request, status, code) => {
    const response = await worker.fetch(request, env);
    const body = await response.json();
    const pass = response.status === status && (code === undefined || body.code === code);
    ok &&= pass;
    lines.push(`${pass ? 'ok  ' : 'FAIL'} ${label}: ${response.status} ${JSON.stringify(body)}`);
  };
  const publish = await signedRequest(device, 'POST', 'https://hashbin.org/api/content');
  await expect('publish with a credential', publish, 200);
  await expect('the same proof again', publish, 401, 'replayed_proof');
  await expect('delete (not granted)', await signedRequest(device, 'DELETE', 'https://hashbin.org/api/content/abc'), 403, 'forbidden');
  await expect('no credential', new Request('https://hashbin.org/api/content', { method: 'POST' }), 401, 'credential_required');
  await expect('unknown route', new Request('https://hashbin.org/nope'), 404, 'not_found');

  // Revocation webhook: point hashbin.org's webhook (the local operator owns it) at a small HTTP
  // server that hands requests to the sample Worker, revoke the credential, and wait for the event.
  const received = [];
  const hook = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const response = await worker.fetch(new Request(`http://localhost${req.url}`, { method: req.method, headers: { 'Content-Type': req.headers['content-type'] || '' }, body: Buffer.concat(chunks) }), env);
    const text = await response.text();
    received.push(`${response.status} ${text}`);
    res.writeHead(response.status, { 'Content-Type': 'application/json' }).end(text);
  });
  await new Promise(resolve => hook.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://localhost:${hook.address().port}/webhooks/devicebasedauth`;
    await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1_000_000 }, 'operator');
    await api('PATCH', '/api/v1/audiences/hashbin.org', { revocation_webhook: url }, 'operator');
    const cid = JSON.parse(Buffer.from(device.credential.split('.')[1], 'base64url')).cid;
    await api('DELETE', `/api/v1/credentials/${cid}`);
    const deadline = Date.now() + 30_000;
    while (!received.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200));
    const delivered = received[0]?.startsWith('200 ') && received[0].includes('credentials.revoked');
    ok &&= !!delivered;
    lines.push(`${delivered ? 'ok  ' : 'FAIL'} revocation webhook: ${received[0] ?? 'nothing arrived'}`);
    await expect('publish after the pushed revocation', await signedRequest(device, 'POST', 'https://hashbin.org/api/content'), 401, 'revoked');
    await api('PATCH', '/api/v1/audiences/hashbin.org', { revocation_webhook: null }, 'operator');
  } finally { hook.close(); }
  return { code: ok ? 0 : 1, output: `${lines.join('\n')}\n` };
}

/**
 * The webhook gate sample: start the approval service, register it as a gate, enroll a device
 * whose grants need it, and ask hashbin.org's online check (as the local operator, who owns
 * hashbin.org) for an action it approves at once, one it refuses, and one it answers late.
 */
async function gateWebhook() {
  const { startApprovalService } = await import('../docs/samples/gate-webhook.mjs');
  const service = await startApprovalService({ origin: ORIGIN, decide: request => request.action === 'hashbin:content:write' ? (request.resource?.startsWith('later:') ? 'later' : 'allow') : 'deny' });
  return checkGateService(service, 'Sample approval service');
}

/**
 * The Python approval service: started as its own process, which prints its URL and key as one
 * JSON line and answers "later:" resources itself through the callback a second later.
 */
async function gateWebhookPython() {
  const child = spawn('python3', ['docs/samples/gate_webhook.py'], { cwd: ROOT, env: { ...process.env, DBA_ORIGIN: ORIGIN }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const started = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 20_000);
    child.stdout.on('data', data => { output += data; const line = output.split('\n')[0]; if (output.includes('\n')) { clearTimeout(timer); try { resolve(JSON.parse(line)); } catch { resolve(null); } } });
    child.stderr.on('data', data => { output += data; });
    child.on('exit', () => { clearTimeout(timer); resolve(null); });
  });
  if (!started) { child.kill(); return { code: 1, output: `the service did not start:\n${output}` }; }
  const result = await checkGateService({ url: started.url, publicJwk: started.public_jwk, pending: [], close: () => child.kill() }, 'Sample Python approval service');
  return { ...result, output: `${output.split('\n')[0]}\n${result.output}` };
}

/**
 * Register an approval service as a webhook gate, enroll a device whose grants need it, and ask
 * hashbin.org's online check for an action it approves at once, one it refuses, and one it
 * answers late (the Node service through `answerLater`, the Python one by itself).
 */
async function checkGateService(service, label) {
  const lines = []; let ok = true;
  const check = (label, pass, detail) => { ok &&= pass; lines.push(`${pass ? 'ok  ' : 'FAIL'} ${label}: ${detail}`); };
  try {
    const gate = await api('POST', '/api/v1/gates', { kind: 'webhook', label, url: service.url, public_jwk: service.publicJwk });
    const tested = await api('POST', `/api/v1/gates/${gate.id}/test`, {});
    check('answers a test message', tested.delivered === true, JSON.stringify({ delivered: tested.delivered, status: tested.status, decision: tested.decision }));
    const device = await enrollDevice({ origin: ORIGIN, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write', 'hashbin:content:delete'], require: { gates: [{ any: [gate.id], timeout_s: 60 }] } }], name: 'gated sample', onApprovalUrl: url => approve(new URL(url).hash.slice(1)) });
    await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1_000_000 }, 'operator');
    const key = await api('POST', '/api/v1/keys', { name: 'gate sample verifier', scopes: ['authorize'] }, 'operator');
    const ask = async (action, resource) => {
      const request = await signedRequest(device, 'POST', 'https://hashbin.org/api/content');
      const response = await fetch(`${ORIGIN}/api/v1/authorize`, { method: 'POST', headers: { Authorization: `ApiKey ${key.secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: device.credential, proof: request.headers.get('DPoP'), request: { method: 'POST', url: request.url }, audience: 'hashbin.org', action, resource }) });
      return response.json();
    };
    // Ask until the gate settles (the site retries after gate_request.retry_after seconds).
    const settle = async (action, resource) => {
      for (let i = 0; i < 30; i++) {
        const decision = await ask(action, resource);
        if (decision.code !== 'gate_pending') return decision;
        if (resource?.startsWith('later:') && service.pending.length) await service.answerLater(service.pending.shift(), 'allow');
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      return { code: 'still pending' };
    };
    const write = await settle('hashbin:content:write', 'doc-1');
    check('approved at once', write.allow === true, JSON.stringify({ allow: write.allow, gates: write.gates }));
    const del = await settle('hashbin:content:delete', 'doc-1');
    check('refused at once', del.code === 'gate_denied', del.code);
    const late = await settle('hashbin:content:write', 'later:doc-2');
    check('approved by a late, signed answer', late.allow === true, JSON.stringify({ allow: late.allow, code: late.code }));
  } finally { service.close(); }
  return { code: ok ? 0 : 1, output: `${lines.join('\n')}\n` };
}

/**
 * The address webhook sample (B10 N6): register it as an address gate, enroll a device whose
 * grant allows one range inline and asks the service for the rest, and check that hashbin.org's
 * online decision allows the range without asking, allows what the service allows (once, then
 * from the cache), refuses what it refuses, and refuses when the service is gone.
 */
async function main() {
  try { await fetch(`${ORIGIN}/health`); console.error(`Something is already listening on ${ORIGIN}; stop it or set DBA_SAMPLES_PORT.`); return 1; } catch { /* free */ }
  const persistDir = await mkdtemp(join(tmpdir(), 'dba-samples-'));
  const extraVars = {};
  if (hasTpmTools()) {
    const dir = await mkdtemp(join(persistDir, 'tpm-ca-'));
    const ca = await makeTpmCa(dir);
    if (ca) { tpmCaDir = dir; extraVars.TPM_EK_TEST_CA = ca; }
  }
  // Money lives in tally: a fake one in this process stands in for it.
  tally = await startFakeTally(Number(process.env.DBA_SAMPLES_TALLY_PORT || 8794));
  vendors = await startSampleVendors({ dbaOrigin: ORIGIN });
  extraVars.LOCAL_VENDOR_ORIGIN = vendors.origin;
  const server = startServer(persistDir, extraVars);
  const stopAll = () => { server.stop(); vendors.close(); tally.close(); };
  process.on('SIGINT', () => { stopAll(); process.exit(130); });
  const failures = []; const skipped = [];
  try {
    await waitForHealth(server);
    await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1_000_000 });
    let credential;
    for (const sample of SAMPLES) {
      if (ONLY && !ONLY.includes(sample.name)) continue;
      if (sample.platform && sample.platform !== process.platform) {
        console.log(`skip ${sample.name}: runs only on ${PLATFORMS[sample.platform] ?? sample.platform}`);
        skipped.push(sample.name);
        continue;
      }
      if (sample.optIn && process.env[sample.optIn] !== '1') {
        console.log(`skip ${sample.name}: set ${sample.optIn}=1 to run it`);
        skipped.push(sample.name);
        continue;
      }
      const missing = sample.needs?.();
      if (typeof missing === 'string') {
        console.log(`${STRICT ? 'FAIL' : 'skip'} ${sample.name}: needs ${missing}`);
        (STRICT ? failures : skipped).push(sample.name);
        continue;
      }
      // As if the owner's account object had just started (an eviction, a deploy): every client
      // then meets a DPoP nonce challenge (401 use_dpop_nonce) and must answer it (task D15).
      await api('POST', '/api/v1/dev/fresh-object');
      const started = Date.now();
      let result;
      if (sample.run) result = await sample.run().catch(error => ({ code: 1, output: `${error.stack}\n` }));
      else {
        const env = { ...process.env, DBA_ORIGIN: ORIGIN, DBA_HOME: await mkdtemp(join(persistDir, 'home-')), ...sample.env?.(), ...await sample.setup?.() };
        if (sample.credential) {
          credential ??= (await enrollDevice({ origin: ORIGIN, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], onApprovalUrl: url => approve(new URL(url).hash.slice(1)) })).credential;
          env.DBA_CREDENTIAL = credential;
        }
        result = await runCommand(sample, env);
      }
      const missed = (sample.expect || []).filter(pattern => !pattern.test(result.output));
      const passed = result.code === 0 && !missed.length;
      console.log(`${passed ? 'ok  ' : 'FAIL'} ${sample.name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
      if (!passed) {
        failures.push(sample.name);
        console.log(`---- output (exit ${result.code}) ----\n${result.output}----`);
        for (const pattern of missed) console.log(`missing: ${pattern}`);
      } else if (process.env.DBA_SAMPLES_VERBOSE) console.log(result.output);
    }
  } catch (error) {
    failures.push('harness');
    console.error(`FAIL harness: ${error.message}\n---- wrangler log ----\n${server.log()}`);
  } finally {
    stopAll();
    await new Promise(resolve => { if (server.child.exitCode !== null) resolve(); else { server.child.on('exit', resolve); setTimeout(resolve, 5000); } });
    await rm(persistDir, { recursive: true, force: true });
  }
  const ran = ONLY ? SAMPLES.filter(sample => ONLY.includes(sample.name)).length : SAMPLES.length;
  console.log(`\n${ran - failures.length - skipped.length} passed, ${failures.length} failed, ${skipped.length} skipped`);
  return failures.length ? 1 : 0;
}

process.exitCode = await main();
