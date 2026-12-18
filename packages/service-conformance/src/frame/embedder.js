// An embedder for the frame protocol cases: a page on a second loopback origin that loads the
// target's /frame/<release>/ in an iframe, performs the handshake (spec/frame.md §3), records
// every message, and lets a case send more. Needs a Playwright browser (ctx.browser).
import { createServer } from 'node:http';

const PAGE = `<!doctype html><meta charset="utf-8"><title>Conformance embedder</title><body><script>
const frame = new URL(decodeURIComponent(location.hash.slice(1)));
window.log = []; window.second = [];
const iframe = document.createElement('iframe');
iframe.src = frame.href;
window.ready = new Promise(resolve => iframe.addEventListener('load', () => {
  const channel = new MessageChannel();
  channel.port1.onmessage = event => window.log.push(event.data);
  iframe.contentWindow.postMessage({ dba: 'frame', v: 1 }, frame.origin, [channel.port2]);
  window.port = channel.port1;
  // A second handshake: the frame accepts only the first (§3), so this port must stay silent.
  const second = new MessageChannel();
  second.port1.onmessage = event => window.second.push(event.data);
  iframe.contentWindow.postMessage({ dba: 'frame', v: 1 }, frame.origin, [second.port2]);
  second.port1.postMessage({ type: 'hello' });
  resolve();
}, { once: true }));
document.body.append(iframe);
window.send = message => window.port.postMessage(message);
</script>`;

/** Bytes, maps and the like do not survive page.evaluate: keep the shape a case checks. */
const plain = value => JSON.parse(JSON.stringify(value, (key, inner) => inner instanceof Object && 'byteLength' in inner ? { byteLength: inner.byteLength } : inner));

/**
 * Open an embedder for one frame release.
 * @param {object} ctx the suite context (ctx.browser, ctx.url)
 * @param {string} release e.g. "v1.6"
 * @param {{ host?: string }} [options] the embedder's host name (default 127.0.0.1)
 */
export async function openEmbedder(ctx, release, { host = '127.0.0.1' } = {}) {
  const server = createServer((request, response) => { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(PAGE); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://${host}:${server.address().port}`;
  const context = await ctx.browser.newContext();
  const page = await context.newPage();
  const frameUrl = ctx.url(`/frame/${release}/`);
  await page.goto(`${origin}/#${encodeURIComponent(frameUrl)}`);
  await page.evaluate(() => window.ready);
  let seen = 0;
  const embedder = {
    origin, page,
    send: message => page.evaluate(m => window.send(m), message),
    /** Every message so far. */
    log: async () => plain(await page.evaluate(() => window.log)),
    second: async () => plain(await page.evaluate(() => window.second)),
    /** The next message (after those already taken) matching `match`, or null after `timeout` ms. */
    async next(match = () => true, timeout = 5000) {
      const deadline = Date.now() + timeout;
      for (;;) {
        const log = await embedder.log();
        for (let i = seen; i < log.length; i++) if (match(log[i])) { seen = i + 1; return log[i]; }
        if (Date.now() > deadline) return null;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    },
    async close() { await context.close(); await new Promise(resolve => server.close(resolve)); }
  };
  return embedder;
}

/** Run `body` with an embedder, closing it afterwards. */
export async function withEmbedder(ctx, release, body, options) {
  const embedder = await openEmbedder(ctx, release, options);
  try { return await body(embedder); } finally { await embedder.close(); }
}
