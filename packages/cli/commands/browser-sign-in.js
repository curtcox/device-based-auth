/** The browser half of an OAuth sign-in from a terminal: open the page, and receive its code on 127.0.0.1. */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

const WAIT_MS = 10 * 60 * 1000;

/** A one-shot server on 127.0.0.1 resolving with the callback URL it receives. */
export function loopback() {
  let resolveUrl; let rejectUrl;
  const received = new Promise((resolve, reject) => { resolveUrl = resolve; rejectUrl = reject; });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Done. You can close this tab and return to the terminal.\n');
    resolveUrl(`http://127.0.0.1${req.url}`);
  });
  const timer = setTimeout(() => rejectUrl(new Error('No answer from the browser within 10 minutes')), WAIT_MS);
  const listening = new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
  const callback = received.finally(() => clearTimeout(timer));
  callback.close = () => { clearTimeout(timer); server.close(); };
  return { listening, callback };
}

/** Best effort: the URL is printed either way. */
export function openBrowser(url) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['explorer.exe', [url]] : ['xdg-open', [url]];
  try { spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* printed above */ }
}
