// Runs every runnable docs example (docs/examples/<slug>/) against a fresh local server
// (`npm run test:examples`; todo/interactive_docs.md DX3, §7).
//
// Each example gets its own funded local account and a runner device enrolled with the grants its
// example.json asks for, approved as that account's owner (LocalDev auth, local mode only), the way
// the reader approves the runner on production. Every cell goes through the same priced fetch the
// runner uses (packages/docs-kit/src/runner-core.js) with every dry run auto-confirmed. The run must
// finish; the operations it called must equal its `uses`; what it spent must stay under its
// `cost`; each quote must equal its charge; and its redacted transcript must match
// transcript.json (rewrite them with --write after a deliberate change).
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enrollDevice } from '../docs/samples/device.mjs';
import { createProof, decodeJws, jwkThumbprint } from '../packages/verify/src/index.js';
import { exampleDirs, loadExample } from '../packages/docs-kit/node/index.mjs';
import { runExample } from '../packages/docs-kit/node/harness.mjs';
import { operationMatcher } from '../packages/docs-kit/src/runner-core.js';
import { docsConfig } from './docs-config.mjs';
import { buildSite } from '../packages/docs-kit/node/index.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.DBA_EXAMPLES_PORT || 8791);
const ORIGIN = `http://localhost:${PORT}`;
const WRITE = process.argv.includes('--write');
const ONLY = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const SHOWN = { dba: 'https://devicebasedauth.org', hashbin: 'https://hashbin.org', cronly: 'https://cronly.org', subetha: 'https://subetha.us' };

async function api(method, path, body, as) {
  const response = await fetch(`${ORIGIN}${path}`, { method, headers: { Authorization: `LocalDev ${as}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${json.error} (${json.code})`);
  return json;
}

function startServer(persistDir) {
  const args = ['wrangler', 'dev', '--config', 'wrangler.local.toml', '--local', '--port', String(PORT), '--persist-to', persistDir,
    '--var', `APP_ORIGIN:${ORIGIN}`, '--var', `ISSUER:${ORIGIN}`, '--var', `STATUS_ORIGIN:${ORIGIN}/status`];
  const child = spawn('npx', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const log = [];
  child.stdout.on('data', d => log.push(d)); child.stderr.on('data', d => log.push(d));
  return { child, stop: () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } }, log: () => Buffer.concat(log).toString() };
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

/** A runner device for one example, enrolled with its grants and approved by its owner. */
async function runnerDevice(owner, grants) {
  const device = await enrollDevice({
    origin: ORIGIN, aud: ['devicebasedauth.org'], grants, name: 'devicebasedauth.org docs runner',
    onApprovalUrl: url => api('POST', '/api/v1/enrollments/approve', { request: new URL(url).hash.slice(1) }, owner), waitSeconds: 60
  });
  const payload = decodeJws(device.credential).payload;
  return { ...device, payload, thumbprint: await jwkThumbprint(device.publicJwk) };
}

async function main() {
  try { await fetch(`${ORIGIN}/health`); console.error(`Something is already listening on ${ORIGIN}; stop it or set DBA_EXAMPLES_PORT.`); return 1; } catch { /* free */ }
  const config = docsConfig();
  const operations = buildSite(config).entries.filter(entry => entry.kind === 'operation').map(entry => ({ id: entry.id, method: entry.method, path: entry.path, billable: entry.billable, origin: ORIGIN }));
  const operationFor = operationMatcher(operations);
  const persistDir = await mkdtemp(join(tmpdir(), 'dba-examples-'));
  const server = startServer(persistDir);
  process.on('SIGINT', () => { server.stop(); process.exit(130); });
  const failures = [];
  try {
    await waitForHealth(server);
    for (const dir of exampleDirs(join(ROOT, 'docs/examples'))) {
      const example = loadExample(dir, 'dba');
      if (ONLY.length && !ONLY.includes(example.slug)) continue;
      if (example.meta.sites.some(site => site !== 'dba')) { console.log(`skip ${example.slug}: needs the joined stack (npm run test:joined)`); continue; }
      const owner = `docs-${example.slug}`;
      await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1_000_000 }, owner);
      const device = await runnerDevice(owner, example.meta.grants || [{ actions: ['dba:credentials:read'] }]);
      const { transcript, problems, spent } = await runExample(example, {
        dir, sites: { dba: ORIGIN }, shownSites: SHOWN, origins: [ORIGIN], operationFor,
        // As the runner's trusted frame does: a step that renews the runner's credential leaves
        // the runner holding the new version.
        send: async request => {
          const response = await fetch(request);
          if (response.status === 200 && request.method === 'POST' && new URL(request.url).pathname === `/api/v1/credentials/${device.payload.cid}/renew`) {
            const body = await response.clone().json();
            if (body.credential && !body.rotated) device.credential = body.credential;
          }
          return response;
        },
        authorize: async (method, url, { nonce } = {}) => ({ Authorization: `DBA ${device.credential}`, DPoP: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method, url, credential: device.credential, nonce }) }),
        dba: { thumbprint: device.thumbprint, publicJwk: device.publicJwk, credential: device.credential, payload: device.payload },
        literals: { [owner]: 'acct_EXAMPLE0001' },
        // The owner submits the dashboard form; here CI makes the same call (LocalDev, local mode only).
        completeHandoff: async ({ method, path, body }) => {
          const response = await fetch(`${ORIGIN}${path}`, { method, headers: { Authorization: `LocalDev ${owner}`, 'Content-Type': 'application/json' }, body: body === null ? undefined : JSON.stringify(body) });
          if (!response.ok) console.error(`  handoff ${method} ${path}: ${await response.text()}`);
          return { status: response.status };
        }
      });
      const path = join(dir, 'transcript.json');
      const text = `${JSON.stringify(transcript, null, 1)}\n`;
      if (WRITE) await writeFile(path, text);
      else if (!existsSync(path)) problems.push(`${example.slug}: transcript.json is missing (run npm run test:examples -- --write)`);
      else {
        const recorded = (await readFile(path, 'utf8')).split('\n'); const now = text.split('\n');
        const at = now.findIndex((line, index) => line !== recorded[index]);
        if (at >= 0 || recorded.length !== now.length) problems.push(`${example.slug}: transcript.json is out of date (run npm run test:examples -- --write); first difference at line ${at + 1}:\n    recorded: ${recorded[at] ?? '(end)'}\n    this run: ${now[at] ?? '(end)'}`);
      }
      if (problems.length) { failures.push(...problems); console.log(`FAIL ${example.slug}\n  ${problems.join('\n  ')}`); }
      else console.log(`ok   ${example.slug} (${transcript.calls.length} calls, ${spent} µ$)`);
    }
  } catch (error) {
    console.error(`FAIL harness: ${error.message}\n---- wrangler log ----\n${server.log()}`);
    failures.push('harness');
  } finally {
    server.stop();
    await rm(persistDir, { recursive: true, force: true });
  }
  if (failures.length) { console.error(`${failures.length} example problem(s)`); return 1; }
  return 0;
}

process.exitCode = await main();
