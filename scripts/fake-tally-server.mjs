/**
 * Serves test-utils/fake-tally.js over HTTP for the browser tests, runnable examples and samples,
 * so they do not need a checkout of ../tally. It answers what DBA calls (service leases,
 * settlements, account views and sign-ups with key tly_dba_test, and the LocalDev top-up and
 * allowance routes behind /api/v1/dev/deposit) and keeps everything in memory. For a real local
 * ledger run `npm run dev:local` in ../tally instead (wrangler.local.toml points at it).
 *
 *   node scripts/fake-tally-server.mjs [port]   (default 8790, tally's local port)
 */
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { fakeTally } from '../test-utils/fake-tally.js';

/** The `--var`s that point a local `wrangler dev` at a fake tally on `port`. */
export const tallyVars = port => ['--var', `TALLY_ORIGIN:http://127.0.0.1:${port}`, '--var', 'TALLY_KEY:tly_dba_test'];

/** Starts a fake tally on `port` (0 picks a free one). Resolves to { port, close }. */
export function startFakeTally(port = 0) {
  const tally = fakeTally();
  const server = createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      if (req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true,"fake":true}'); return; }
      const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
      const response = await tally.fetch(request);
      res.writeHead(response.status, { 'Content-Type': 'application/json' });
      res.end(await response.text());
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":"Bad request","code":"bad_request"}');
    }
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { port } = await startFakeTally(Number(process.argv[2] || process.env.FAKE_TALLY_PORT || 8790));
  console.log(`fake tally on http://127.0.0.1:${port}`);
}
