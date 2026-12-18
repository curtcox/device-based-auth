// Runs the service conformance suite (packages/service-conformance, spec/service-conformance.md)
// over real HTTP against a fresh local server: `npm run test:conformance`. Unlike the in-process
// run in `npm test`, this one goes through wrangler's asset server and runs the frame protocol
// cases in Chromium. Options after `--` go to the suite's CLI (--only, --json; --browser is on).
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeTally, tallyVars } from './fake-tally-server.mjs';
import { main, parseArgs } from '../packages/service-conformance/src/cli.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.DBA_CONFORMANCE_PORT || 8795);
const ORIGIN = `http://localhost:${PORT}`;

function startServer(persistDir, tallyPort) {
  const args = ['wrangler', 'dev', '--config', 'wrangler.local.toml', '--local', '--port', String(PORT), '--persist-to', persistDir,
    '--var', `APP_ORIGIN:${ORIGIN}`, '--var', `ISSUER:${ORIGIN}`, '--var', `STATUS_ORIGIN:${ORIGIN}/status`, ...tallyVars(tallyPort)];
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

async function run() {
  try { await fetch(`${ORIGIN}/health`); console.error(`Something is already listening on ${ORIGIN}; stop it or set DBA_CONFORMANCE_PORT.`); return 1; } catch { /* free */ }
  const options = { ...parseArgs(['--origin', ORIGIN, ...process.argv.slice(2)]), browser: true };
  const persistDir = await mkdtemp(join(tmpdir(), 'dba-conformance-'));
  const tally = await startFakeTally(Number(process.env.DBA_CONFORMANCE_TALLY_PORT || 8796));
  const server = startServer(persistDir, tally.port);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.stop(); tally.close(); process.exit(130); });
  let failed = 1;
  try {
    await waitForHealth(server);
    const results = await main(options);
    if (options.json) console.log(JSON.stringify(results, null, 1));
    failed = results.filter(result => !result.ok).length;
    console.log(`${results.length - failed} of ${results.length} passed`);
  } catch (error) {
    console.error(`FAIL harness: ${error.stack || error.message}\n---- wrangler log ----\n${server.log()}`);
  } finally {
    server.stop(); tally.close();
    await rm(persistDir, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

process.exitCode = await run();
