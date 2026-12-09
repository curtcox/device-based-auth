// Runs the docs examples (docs/examples/<slug>/) against a fresh local server
// (`npm run test:examples`; todo/interactive_docs.md DX3, §7): every example except those that
// need linked sibling accounts, which `npm run test:joined` runs on the four-site stack. What is
// checked is described in scripts/examples-harness.mjs. `--write` rewrites the transcripts; names
// after the options run only those examples.
import { spawn } from 'node:child_process';
import { startFakeTally, tallyVars } from './fake-tally-server.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runExamples, needsJoinedStack } from './examples-harness.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.DBA_EXAMPLES_PORT || 8791);
const ORIGIN = `http://localhost:${PORT}`;
const WRITE = process.argv.includes('--write');
const ONLY = process.argv.slice(2).filter(arg => !arg.startsWith('--'));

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

async function main() {
  try { await fetch(`${ORIGIN}/health`); console.error(`Something is already listening on ${ORIGIN}; stop it or set DBA_EXAMPLES_PORT.`); return 1; } catch { /* free */ }
  const persistDir = await mkdtemp(join(tmpdir(), 'dba-examples-'));
  // Money lives in tally: a fake one in this process stands in for it.
  // A fixed port: transcripts record the top-up link it makes.
  const tally = await startFakeTally(Number(process.env.DBA_EXAMPLES_TALLY_PORT || 8793));
  const server = startServer(persistDir, tally.port);
  process.on('SIGINT', () => { server.stop(); tally.close(); process.exit(130); });
  let failures = [];
  try {
    await waitForHealth(server);
    failures = await runExamples({
      sites: { dba: ORIGIN }, write: WRITE, ownerFor: example => `docs-${example.slug}`,
      select: example => {
        if (ONLY.length && !ONLY.includes(example.slug)) return false;
        if (needsJoinedStack(example)) { console.log(`skip ${example.slug}: needs the joined stack (npm run test:joined)`); return false; }
        return true;
      }
    });
  } catch (error) {
    console.error(`FAIL harness: ${error.message}\n---- wrangler log ----\n${server.log()}`);
    failures.push('harness');
  } finally {
    server.stop(); tally.close();
    await rm(persistDir, { recursive: true, force: true });
  }
  if (failures.length) { console.error(`${failures.length} example problem(s)`); return 1; }
  return 0;
}

process.exitCode = await main();
