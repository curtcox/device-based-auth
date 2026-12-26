// A fresh local DBA Worker (`wrangler dev`) for the scripts that check it over real HTTP:
// run-samples.mjs, run-examples.mjs and run-conformance.mjs.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tallyVars } from './fake-tally-server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Is something already answering at `origin`? Says so, naming the variable that moves the port. */
export async function portTaken(origin, variable) {
  try { await fetch(`${origin}/health`); } catch { return false; }
  console.error(`Something is already listening on ${origin}; stop it or set ${variable}.`);
  return true;
}

/**
 * Where the Worker on `port` takes a debugger. Left to itself, wrangler looks for a free port, and two
 * that start at the same moment find the same one: the second exits with "Address already in use".
 */
const inspectorPort = port => port + 1000;

/**
 * The command (for npx) that serves the Worker on `port` as its own origin, its storage in `persistDir`
 * and its money at the tally on `tallyPort`. `vars` are extra Worker variables.
 */
export function workerCommand({ port, persistDir, tallyPort, vars = {} }) {
  const origin = `http://localhost:${port}`;
  const all = { APP_ORIGIN: origin, ISSUER: origin, STATUS_ORIGIN: `${origin}/status`, ...vars };
  return ['wrangler', 'dev', '--config', 'wrangler.local.toml', '--local', '--port', String(port), '--inspector-port', String(inspectorPort(port)), '--persist-to', persistDir,
    ...Object.entries(all).flatMap(([name, value]) => ['--var', `${name}:${value}`]), ...tallyVars(tallyPort)];
}

/** Start the Worker of workerCommand(). Returns { child, origin, stop(), log() }. */
export function startWorker(options) {
  // Its own process group, so stopping it also stops workerd underneath npx and wrangler.
  const child = spawn('npx', workerCommand(options), { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const log = [];
  child.stdout.on('data', d => log.push(d)); child.stderr.on('data', d => log.push(d));
  const stop = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } };
  return { child, origin: `http://localhost:${options.port}`, stop, log: () => Buffer.concat(log).toString() };
}

/** Wait until the Worker answers /health; throws if it exits or takes too long. */
export async function waitForHealth({ child, origin }, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`wrangler exited (${child.exitCode})`);
    try { if ((await fetch(`${origin}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('wrangler did not answer /health in time');
}
