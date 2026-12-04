// Serves the docs runner locally (todo/interactive_docs.md DX4), with the same files and headers
// as production but local origins, so docs on a local server can embed it. 127.0.0.1 and
// localhost are different sites to a browser, as the runner's domain is on production.
//
//   node scripts/serve-runner.mjs [--port 8789] [--dba http://localhost:8787] [--docs http://localhost:8787]
//   then open http://localhost:8787/docs/examples/whoami.html?runner=http://127.0.0.1:8789
import { createServer } from 'node:http';
import { runnerSite } from '../packages/docs-kit/node/runner-site.mjs';
import { runnerSiteOptions } from './docs-config.mjs';

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json' };

/** Headers per path from a `_headers` file (exact paths and `*` globs). */
export function parseHeaders(text) {
  const rules = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (!/^\s/.test(line)) { rules.push({ pattern: new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`), headers: {} }); continue; }
    const at = line.indexOf(':');
    rules.at(-1).headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return path => Object.assign({}, ...rules.filter(rule => rule.pattern.test(path)).map(rule => rule.headers));
}

/**
 * Start the local runner.
 * @param {{ port?: number, dba?: string, docs?: string[] }} [options]
 * @returns {Promise<{ origin: string, close: () => Promise<void> }>}
 */
export function serveRunner({ port = 8789, dba = 'http://localhost:8787', docs = ['http://localhost:8787'] } = {}) {
  const origin = `http://127.0.0.1:${port}`;
  const files = runnerSite(runnerSiteOptions({ runnerOrigin: origin, sites: { dba }, docsOrigins: docs, extraOrigins: [], dashboard: `${dba}/app.html` }));
  const headersFor = parseHeaders(files.get('_headers'));
  const server = createServer((request, response) => {
    const path = new URL(request.url, origin).pathname;
    const name = path === '/' ? 'index.html' : path.slice(1);
    if (!files.has(name) || name === '_headers') { response.writeHead(404, { 'Content-Type': 'text/plain' }); response.end('not found'); return; }
    response.writeHead(200, { 'Content-Type': TYPES[name.split('.').pop()] || 'application/octet-stream', 'Cache-Control': 'no-store', ...headersFor(path) });
    response.end(files.get(name));
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ origin, close: () => new Promise(done => server.close(() => done())) })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = name => { const index = process.argv.indexOf(`--${name}`); return index > 0 ? process.argv[index + 1] : undefined; };
  const docs = arg('docs') || 'http://localhost:8787';
  const { origin } = await serveRunner({ port: Number(arg('port') || 8789), dba: arg('dba') || 'http://localhost:8787', docs: docs.split(',') });
  console.log(`docs runner at ${origin} (embeddable from ${docs})`);
}
