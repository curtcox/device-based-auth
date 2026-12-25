// The embeddable frame (spec/frame.md §11, task S16) in a real browser: an embedder page on a
// second loopback origin (http://127.0.0.1:<port>, a different site from the frame at
// localhost:8787) and a fake audience registered as localhost:<port>.
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { separateVisitors, signIn, fund, uniqueName, asLocal, startEnrollment } from './helpers.js';
import { generateKeyPair, exportPublicJwk, signJws } from '../../packages/verify/src/index.js';
import { dirFor, releaseOf } from '../../scripts/build-frame.mjs';

separateVisitors();
test.describe.configure({ mode: 'serial' });
// app.test is a non-loopback http origin for the refusal test.
test.use({ launchOptions: { args: ['--host-resolver-rules=MAP app.test 127.0.0.1'], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) } });

const FRAME = 'http://localhost:8787/frame/v1/';
// The newest release, for behaviour that 1.0 does not have.
const LATEST = `http://localhost:8787/frame/${dirFor(releaseOf())}/`;
let embedder; let audience; let embedderPort; let audiencePort; let namespace;
const seen = []; const streams = [];

const listen = server => new Promise(resolve => server.listen(0, () => resolve(server.address().port)));

/**
 * The embedder page: the embedding code from the "Static web apps" docs page (so the published
 * sample is what these tests run), pointed at the local frame, plus a recorder of every message
 * and a second handshake that the frame must ignore.
 */
let sample = '';
const embedderPage = ({ sandboxed = false } = {}) => `<!doctype html><meta charset="utf-8"><title>Embedder</title>
<h1>Embedder</h1>
${sandboxed ? `<iframe id="inner" sandbox="allow-scripts" srcdoc="${clientScript().replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>` : clientScript()}`;
const clientScript = () => `<script>window.log = []; window.handle = m => window.log.push(m);</script>
${sample}
<script>
window.send = send;
port.then(p => {
  window.port = p;
  const second = new MessageChannel(); window.second = []; second.port1.onmessage = e => window.second.push(e.data);
  iframe.contentWindow.postMessage({ dba: 'frame', v: 1 }, FRAME_ORIGIN, [second.port2]);
  second.port1.postMessage({ type: 'hello' });
  send({ type: 'hello' });
});
</script>`;

test.beforeAll(async ({ request }) => {
  const docs = await (await request.get('/docs/static-web-apps.html')).text();
  const code = docs.match(/<pre class="code" id="embed-sample"><code>([\s\S]*?)<\/code><\/pre>/)[1];
  sample = code.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
    .replace("'https://devicebasedauth.org'", "'http://localhost:8787'").replace('https://devicebasedauth.org/frame/v1/', FRAME);
  expect(sample).toContain(FRAME);
  expect(sample).toContain("'http://localhost:8787'");
  embedder = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const html = embedderPage({ sandboxed: req.url.startsWith('/sandboxed') });
    res.end(req.url.startsWith('/latest') ? html.replaceAll(FRAME, LATEST) : html);
  });
  audience = createServer((req, res) => {
    const cors = { 'Access-Control-Allow-Origin': 'http://localhost:8787', 'Access-Control-Allow-Headers': 'Authorization, DPoP, DBA-Confirmation, Content-Type, Idempotency-Key, X-Dry-Run, CF-Connecting-IP', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE', 'Access-Control-Expose-Headers': 'x-cost-micros, DPoP-Nonce' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization, dpop: req.headers.dpop, origin: req.headers.origin, referer: req.headers.referer, cookie: req.headers.cookie });
    if (req.url === '/stream') {
      const stream = { closed: false, sent: 0 };
      streams.push(stream);
      res.writeHead(200, { ...cors, 'Content-Type': 'application/x-ndjson' });
      const timer = setInterval(() => { res.write(`{"n":${stream.sent++}}\n`); }, 50);
      res.on('close', () => { stream.closed = true; clearInterval(timer); });
      return;
    }
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Content-Length': '11', 'x-cost-micros': '40', 'DPoP-Nonce': 'audience-nonce', 'Set-Cookie': 'a=b' });
    res.end(JSON.stringify({ ok: true }));
  });
  [embedderPort, audiencePort] = await Promise.all([listen(embedder), listen(audience)]);
  namespace = `fe${crypto.randomUUID().slice(0, 6).replace(/-/g, '')}`;
  const owner = uniqueName('audience');
  await fund(request, owner);
  const registered = await request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name: `localhost:${audiencePort}`, namespace, catalog: [{ action: `${namespace}:read`, description: 'Read things.' }, { action: `${namespace}:write`, description: 'Write things.' }] } });
  expect(registered.ok()).toBeTruthy();
});
test.afterAll(() => { embedder?.close(); audience?.close(); });

const grants = () => [{ audience: `localhost:${audiencePort}`, actions: [`${namespace}:read`, `${namespace}:write`], limits: { spend_usd_per_month: 1 } }];
const until = (page, type, id) => page.waitForFunction(([t, i]) => window.log?.some(m => m.type === t && (i === undefined || m.id === i)), [type, id]);
const last = (page, type, id) => page.evaluate(([t, i]) => window.log.filter(m => m.type === t && (i === undefined || m.id === i)).at(-1), [type, id]);

/** Open the embedder, connect, approve in the popup; returns the popup's approval page. */
async function connect(page, owner, path = '/') {
  await page.goto(`http://127.0.0.1:${embedderPort}${path}`);
  await until(page, 'ready');
  await page.evaluate(g => window.send({ type: 'connect', grants: g, label: 'Frame test' }), grants());
  await until(page, 'show');
  const frame = page.frameLocator('#dba');
  await expect(frame.locator('#panel')).toContainText(`http://127.0.0.1:${embedderPort}`);
  const popupEvent = page.waitForEvent('popup');
  await frame.getByRole('button', { name: 'Review on devicebasedauth.org…' }).click();
  const popup = await popupEvent;
  await expect(popup.locator('#requested-by')).toContainText(`http://127.0.0.1:${embedderPort}`);
  return { popup, frame, owner };
}

test('serves the frame document frameable by any origin and nothing else', async ({ request }) => {
  const frame = await request.get('/frame/v1/');
  expect(frame.status()).toBe(200);
  expect(frame.headers()['content-security-policy']).toContain('frame-ancestors *');
  expect(frame.headers()['content-security-policy']).toContain(`http://localhost:${audiencePort}`);
  expect(frame.headers()['x-frame-options']).toBeUndefined();
  expect(frame.headers()['referrer-policy']).toBe('no-referrer');
  for (const path of ['/frame/v1/forget.html', '/', '/approve.html', '/docs/static-web-apps.html']) {
    const response = await request.get(path);
    expect(response.headers()['content-security-policy'], path).toContain("frame-ancestors 'none'");
    expect(response.headers()['x-frame-options'], path).toBe('DENY');
  }
  const integrity = await (await request.get('/frame/integrity.json')).json();
  expect(Object.keys(integrity.v1)).toContain('frame.js');
});

test('binds to the first handshake from a loopback embedder and refuses opaque and plain-http origins', async ({ page }) => {
  await page.goto(`http://127.0.0.1:${embedderPort}/`);
  await until(page, 'ready');
  expect(await last(page, 'ready')).toEqual({ type: 'ready', v: 1, release: '1.0', embedder: `http://127.0.0.1:${embedderPort}`, storage: 'persistent' });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.second)).toEqual([]);

  // A sandboxed iframe has an opaque origin ("null"): no session.
  await page.goto(`http://127.0.0.1:${embedderPort}/sandboxed`);
  const inner = page.frame({ url: /^about:srcdoc/ });
  await page.waitForTimeout(1500);
  expect(await inner.evaluate(() => window.log)).toEqual([]);

  // http on a non-loopback host: no session.
  await page.goto(`http://app.test:${embedderPort}/`);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.log)).toEqual([]);
});

test('enrolls through the panel and an approval popup that names the embedder, then signs requests without leaking secrets', async ({ page, context, request }) => {
  const owner = uniqueName('framer');
  await fund(request, owner);
  await signIn(await context.newPage(), owner);
  const { popup } = await connect(page, owner);
  await expect(popup.locator('#requested-by')).toContainText('paid from your devicebasedauth.org account');
  await expect(popup.locator('#requested-by')).toContainText(/Approving costs \$/);
  await expect(popup.locator('#shared-origin-warning')).toHaveCount(0);
  await expect(popup.getByRole('heading', { level: 2 })).toContainText(`http://127.0.0.1:${embedderPort} (Chrome`);
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await until(page, 'connected');
  await expect(page.locator('#dba')).toBeHidden();
  expect(await last(page, 'connected')).toMatchObject({ audiences: [`localhost:${audiencePort}`] });

  const url = `http://localhost:${audiencePort}/things?x=1`;
  await page.evaluate(u => window.send({ type: 'request', id: 'r1', method: 'POST', url: u, headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' }), url);
  await until(page, 'end', 'r1');
  expect(await last(page, 'head', 'r1')).toEqual({ type: 'head', id: 'r1', status: 200, headers: { 'content-type': 'application/json', 'x-cost-micros': '40', 'content-length': '11' } });
  expect(await page.evaluate(() => new TextDecoder().decode(window.log.find(m => m.type === 'chunk' && m.id === 'r1').bytes))).toBe('{"ok":true}');
  const got = seen.at(-1);
  expect(got).toMatchObject({ method: 'POST', url: '/things?x=1', origin: 'http://localhost:8787' });
  expect(got.authorization).toMatch(/^DBA eyJ/);
  expect(got.dpop).toMatch(/^eyJ/);
  expect(got.referer).toBeUndefined();
  expect(got.cookie).toBeUndefined();

  // Refusals: another origin, devicebasedauth.org itself, a forbidden header, session and secret actions.
  await page.evaluate(audienceUrl => {
    window.send({ type: 'request', id: 'x1', method: 'GET', url: 'https://example.com/' });
    window.send({ type: 'request', id: 'x2', method: 'GET', url: 'http://localhost:8787/api/v1/account' });
    window.send({ type: 'request', id: 'x3', method: 'GET', url: audienceUrl, headers: { Authorization: 'x' } });
    window.send({ type: 'connect', grants: [{ audience: 'cronly.org', actions: ['cronly:session'], limits: { spend_usd_per_month: 1 } }] });
    window.send({ type: 'connect', grants: [{ audience: 'cronly.org', actions: ['cronly:secrets:write'], limits: { spend_usd_per_month: 1 } }] });
  }, `http://localhost:${audiencePort}/`);
  await page.waitForFunction(() => window.log.filter(m => m.type === 'error').length >= 5);
  const errors = await page.evaluate(() => window.log.filter(m => m.type === 'error').map(m => [m.id ?? null, m.code]));
  expect(errors).toEqual([['x1', 'forbidden_destination'], ['x2', 'forbidden_destination'], ['x3', 'forbidden_header'], [null, 'forbidden_action'], [null, 'forbidden_action']]);

  // Nothing secret ever reached the embedder.
  const text = await page.evaluate(() => JSON.stringify(window.log, (k, v) => v instanceof Uint8Array ? new TextDecoder().decode(v) : v));
  expect(text).not.toMatch(/eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/);
  expect(text).not.toContain(got.authorization.slice(4, 60));
  expect(text).not.toContain('audience-nonce');

  // A reload reuses the stored credential without asking.
  await page.reload();
  await until(page, 'ready');
  await page.evaluate(g => window.send({ type: 'connect', grants: g }), grants());
  await until(page, 'connected');
  expect(await page.evaluate(() => window.log.some(m => m.type === 'show'))).toBe(false);
});

test('streams in chunks; abort, disconnect and removing the iframe end the upstream request', async ({ page, context, request }) => {
  const owner = uniqueName('streamer');
  await fund(request, owner);
  await signIn(await context.newPage(), owner);
  const { popup } = await connect(page, owner);
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await until(page, 'connected');
  const before = streams.length;
  await page.evaluate(u => window.send({ type: 'request', id: 's1', method: 'GET', url: u, headers: { Accept: 'application/x-ndjson' }, stream: true }), `http://localhost:${audiencePort}/stream`);
  await until(page, 'head', 's1');
  await page.waitForFunction(() => window.log.filter(m => m.type === 'chunk' && m.id === 's1').length >= 3);
  expect(await page.evaluate(() => window.log.filter(m => m.type === 'chunk').every(m => m.bytes instanceof Uint8Array && m.bytes.byteLength <= 65536))).toBe(true);
  // abort { id } on a second stream reports aborted and ends that upstream request.
  await page.evaluate(u => window.send({ type: 'request', id: 's2', method: 'GET', url: u, stream: true }), `http://localhost:${audiencePort}/stream`);
  await until(page, 'head', 's2');
  await page.evaluate(() => window.send({ type: 'abort', id: 's2' }));
  await until(page, 'error', 's2');
  expect((await last(page, 'error', 's2')).code).toBe('aborted');
  await expect.poll(() => streams[before + 1]?.closed).toBe(true);
  expect(streams[before].closed).toBe(false);
  // Browsers do not yet tell the frame when the embedder closes its port (no MessagePort close
  // event in Chromium 143), so the session ends with disconnect or by removing the iframe (§3).
  await page.evaluate(u => window.send({ type: 'request', id: 's3', method: 'GET', url: u, stream: true }), `http://localhost:${audiencePort}/stream`);
  await until(page, 'head', 's3');
  await page.evaluate(() => window.send({ type: 'disconnect' }));
  await expect.poll(() => streams[before].closed).toBe(true);
  await expect.poll(() => streams[before + 2]?.closed).toBe(true);
  expect((await page.evaluate(() => window.log.filter(m => m.type === 'error').map(m => [m.id, m.code])))).toEqual([['s2', 'aborted'], ['s1', 'aborted'], ['s3', 'aborted']]);
  await page.evaluate(g => window.send({ type: 'connect', grants: g }), grants());
  await page.waitForFunction(() => window.log.filter(m => m.type === 'connected').length === 2);
  await page.evaluate(u => window.send({ type: 'request', id: 's4', method: 'GET', url: u, stream: true }), `http://localhost:${audiencePort}/stream`);
  await until(page, 'head', 's4');
  await page.evaluate(() => { window.port.close(); document.getElementById('dba').remove(); });
  await expect.poll(() => streams[before + 3]?.closed, { timeout: 10000 }).toBe(true);
});

test('the approval page warns that every app on a shared origin can use the device', async ({ page, request }) => {
  const owner = uniqueName('shared');
  await fund(request, owner);
  const pair = await generateKeyPair(false);
  const signed = await signJws({ typ: 'dba-enroll+jwt', jwk: await exportPublicJwk(pair.publicKey) }, { iat: Math.floor(Date.now() / 1000), aud: ['cronly.org'], grants: [{ actions: ['cronly:read'], limits: { spend_usd_per_month: 1 } }], device: { name: 'https://someone.github.io (Chrome)', kind: 'browser' }, requested_by: 'https://someone.github.io', return_origin: 'http://localhost:8787' }, pair.privateKey);
  const start = await (await request.post('/api/v1/enrollments', { data: { request: signed } })).json();
  await signIn(page, owner);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#requested-by')).toContainText('https://someone.github.io');
  await expect(page.locator('#github-pages-owner')).toContainText('github.io — GitHub user someone');
  await expect(page.locator('#github-pages-own')).not.toContainText('your own GitHub Pages');
  await expect(page.locator('#shared-origin-warning')).toContainText('Every app on that address can use this device');
  // When the approver has linked GitHub identity "someone", the approval page marks it as their own Pages.
  const linked = await request.post('/api/v1/dev/identities', {
    headers: { Authorization: `LocalDev ${owner}` },
    data: { provider: 'github', instance: 'github.com', subject: String(Date.now()), display: { login: 'someone' } }
  });
  expect(linked.status()).toBe(200);
  await page.reload();
  await expect(page.locator('#github-pages-own')).toContainText('your own GitHub Pages');
  // An ordinary enrollment shows no "requested by" block.
  const plain = await startEnrollment(request);
  await page.goto(`/approve.html#${plain.request}`);
  await expect(page.locator('#request-summary')).toBeVisible();
  await expect(page.locator('#requested-by')).toHaveCount(0);
});

test('forget asks in a top-level popup, then revokes the credential and deletes the key', async ({ page, context, request }) => {
  const owner = uniqueName('forgetter');
  await fund(request, owner);
  await signIn(await context.newPage(), owner);
  const { popup, frame } = await connect(page, owner);
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await until(page, 'connected');
  await page.evaluate(() => window.send({ type: 'forget' }));
  await page.waitForFunction(() => window.log.some(m => m.type === 'show' && m.reason === 'confirm_forget'));
  const forgetEvent = page.waitForEvent('popup');
  await frame.getByRole('button', { name: 'Continue on devicebasedauth.org…' }).click();
  const confirm = await forgetEvent;
  await expect(confirm.locator('#forget-origin')).toHaveText(`http://127.0.0.1:${embedderPort}`);
  await confirm.getByRole('button', { name: 'Forget and revoke' }).click();
  await page.waitForFunction(() => window.log.some(m => m.type === 'status' && m.state === 'revoked'));
  const list = await (await request.get('/api/v1/credentials', { headers: asLocal(owner) })).json();
  expect(list.items.map(c => c.state)).toEqual(['revoked']);
  await page.reload();
  await until(page, 'ready');
  await page.evaluate(() => window.send({ type: 'status' }));
  await until(page, 'status');
  expect((await last(page, 'status')).state).toBe('none');
});

test('asks for a new approval after the device was revoked in DBA', async ({ page, context, request }) => {
  const owner = uniqueName('revoker');
  await fund(request, owner);
  await signIn(await context.newPage(), owner);
  const { popup } = await connect(page, owner, '/latest');
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await until(page, 'connected');
  const listed = async () => (await (await request.get('/api/v1/credentials', { headers: asLocal(owner) })).json()).items;
  const [{ cid }] = await listed();
  // While it is good, a reload connects without asking.
  await page.reload();
  await until(page, 'ready');
  expect((await last(page, 'ready')).release).toBe(releaseOf());
  await page.evaluate(g => window.send({ type: 'connect', grants: g }), grants());
  await until(page, 'connected');
  expect(await last(page, 'show')).toBeUndefined();
  expect((await request.delete(`/api/v1/credentials/${cid}`, { headers: asLocal(owner) })).ok()).toBeTruthy();
  // The first approval window is still open and is used again, so it must show the new request.
  await page.goto(`http://127.0.0.1:${embedderPort}/latest`);
  await until(page, 'ready');
  await page.evaluate(g => window.send({ type: 'connect', grants: g }), grants());
  await page.frameLocator('#dba').getByRole('button', { name: 'Review on devicebasedauth.org…' }).click();
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await until(page, 'connected');
  expect((await listed()).map(c => c.state).sort()).toEqual(['active', 'revoked']);
});
