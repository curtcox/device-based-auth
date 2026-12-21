// Runs the service conformance suite (packages/service-conformance, spec/service-conformance.md)
// over real HTTP against a fresh local server: `npm run test:conformance`. Unlike the in-process
// run in `npm test`, this one goes through wrangler's asset server and runs the frame protocol
// cases in Chromium. Options after `--` go to the suite's CLI (--only, --json; --browser is on).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeTally } from './fake-tally-server.mjs';
import { portTaken, startWorker, waitForHealth } from './local-worker.mjs';
import { main, parseArgs } from '../packages/service-conformance/src/cli.js';

const PORT = Number(process.env.DBA_CONFORMANCE_PORT || 8795);
const ORIGIN = `http://localhost:${PORT}`;

async function run() {
  if (await portTaken(ORIGIN, 'DBA_CONFORMANCE_PORT')) return 1;
  const options = { ...parseArgs(['--origin', ORIGIN, ...process.argv.slice(2)]), browser: true };
  const persistDir = await mkdtemp(join(tmpdir(), 'dba-conformance-'));
  const tally = await startFakeTally(Number(process.env.DBA_CONFORMANCE_TALLY_PORT || 8796));
  const server = startWorker({ port: PORT, persistDir, tallyPort: tally.port });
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
