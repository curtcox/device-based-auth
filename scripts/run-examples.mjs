// Runs the docs examples (docs/examples/<slug>/) against a fresh local server
// (`npm run test:examples`; todo/interactive_docs.md DX3, §7): every example except those that
// need linked sibling accounts, which `npm run test:joined` runs on the four-site stack. What is
// checked is described in scripts/examples-harness.mjs. `--write` rewrites the transcripts; names
// after the options run only those examples.
import { startFakeTally } from './fake-tally-server.mjs';
import { portTaken, startWorker, waitForHealth } from './local-worker.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runExamples, needsJoinedStack } from './examples-harness.mjs';

const PORT = Number(process.env.DBA_EXAMPLES_PORT || 8791);
const ORIGIN = `http://localhost:${PORT}`;
/** The usual tally port, which transcripts record in the top-up link whichever port a run used. */
const TALLY_PORT = 8793;
const WRITE = process.argv.includes('--write');
const ONLY = process.argv.slice(2).filter(arg => !arg.startsWith('--'));

async function main() {
  if (await portTaken(ORIGIN, 'DBA_EXAMPLES_PORT')) return 1;
  const persistDir = await mkdtemp(join(tmpdir(), 'dba-examples-'));
  // Money lives in tally: a fake one in this process stands in for it.
  const tally = await startFakeTally(Number(process.env.DBA_EXAMPLES_TALLY_PORT || TALLY_PORT));
  const server = startWorker({ port: PORT, persistDir, tallyPort: tally.port });
  process.on('SIGINT', () => { server.stop(); tally.close(); process.exit(130); });
  let failures = [];
  try {
    await waitForHealth(server);
    failures = await runExamples({
      sites: { dba: ORIGIN }, write: WRITE, ownerFor: example => `docs-${example.slug}`,
      literals: { [`http://127.0.0.1:${tally.port}/`]: `http://127.0.0.1:${TALLY_PORT}/` },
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
