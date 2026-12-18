// The frame end to end (spec/frame.md §5–§8), on the newest published release: consent through a
// top-level popup, approval by the owner, signed requests to a registered audience that a relying
// site verifies, refusals, streaming and abort, reuse after a reload, declining, and forget.
//
// The suite approves through the REST API as the adapter's owner, with the request taken from the
// popup's approval_url, and relies on this much of the frame's pages (spec/service-conformance.md
// §3): the panel's first button opens the popup and its last declines; forget.html's first button
// confirms.
import { createServer } from 'node:http';
import { createVerifier } from '../../../verify/src/index.js';
import { check, describe } from '../context.js';
import { openEmbedder } from './embedder.js';

const JWS = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/;

/** The newest release, by version number (v1.10 after v1.9). */
export function latestRelease(ctx) {
  const version = release => release.slice(1).split('.').map(Number);
  return Object.keys(ctx.frameReleases || {}).sort((a, b) => { const [x, y] = [version(a), version(b)]; return (x[0] - y[0]) || ((x[1] ?? 0) - (y[1] ?? 0)); }).at(-1);
}

/** A relying site on loopback: verifies every request it gets and records what it saw. */
async function startAudience(ctx) {
  const seen = []; const streams = [];
  let verifier = null; let name = '';
  const server = createServer(async (req, res) => {
    const cors = { 'Access-Control-Allow-Origin': ctx.origin, 'Access-Control-Allow-Headers': 'Authorization, DPoP, DBA-Confirmation, Content-Type, Idempotency-Key, X-Dry-Run', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE', 'Access-Control-Expose-Headers': 'x-cost-micros, DPoP-Nonce' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const headers = new Headers(Object.entries(req.headers).filter(([, value]) => typeof value === 'string'));
    const request = new Request(`http://${name}${req.url}`, { method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    const verdict = await verifier.authenticateRequest(request);
    seen.push({ method: req.method, url: req.url, origin: req.headers.origin, referer: req.headers.referer, cookie: req.headers.cookie, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString(), verdict });
    if (req.url === '/stream') {
      const stream = { closed: false };
      streams.push(stream);
      res.writeHead(200, { ...cors, 'Content-Type': 'application/x-ndjson' });
      let n = 0; const timer = setInterval(() => res.write(`{"n":${n++}}\n`), 50);
      res.on('close', () => { stream.closed = true; clearInterval(timer); });
      return;
    }
    const body = JSON.stringify({ ok: verdict.ok });
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)), 'x-cost-micros': '40', 'DPoP-Nonce': 'audience-nonce', 'Set-Cookie': 'conformance=1' });
    res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  name = `localhost:${server.address().port}`;
  const issuer = (await ctx.call('GET', '/.well-known/openid-configuration')).body.issuer;
  verifier = createVerifier({ issuer, audience: name, fetch: (url, init) => ctx.fetch(String(url), init), statusTtl: 0 });
  return { name, origin: `http://${name}`, seen, streams, verifier, close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }) };
}

/**
 * An owner with money, a registered loopback audience the frame can reach, and an embedder on the
 * newest release. `body` gets them; everything is closed afterwards.
 */
async function withSetup(ctx, label, body) {
  const owner = await ctx.owner(label);
  await ctx.fund(owner, 2_000_000);
  const audience = await startAudience(ctx);
  const namespace = `sc${ctx.run}${label}`.replace(/[^a-z0-9]/g, '').slice(0, 24);
  const registered = await ctx.call('POST', '/api/v1/audiences', { auth: owner.authorization, body: { name: audience.name, namespace, catalog: [{ action: `${namespace}:read`, description: 'Read.' }, { action: `${namespace}:write`, description: 'Write.' }] } });
  check(registered.status === 200, `POST /api/v1/audiences: ${describe(registered)}`);
  const release = latestRelease(ctx);
  // A newly registered audience becomes reachable within five minutes (§2).
  for (let waited = 0; ; waited += 10_000) {
    const csp = (await ctx.fetch(`/frame/${release}/`)).headers.get('Content-Security-Policy') || '';
    if (csp.includes(audience.origin) || / https: /.test(` ${csp} `)) break;
    check(waited < 330_000, `the frame's connect-src still lacks ${audience.origin} five minutes after it was registered`);
    await ctx.pause(10_000);
  }
  const embedder = await openEmbedder(ctx, release);
  const grants = [{ audience: audience.name, actions: [`${namespace}:read`, `${namespace}:write`], limits: { spend_usd_per_month: 1 } }];
  try { return await body({ owner, audience, embedder, grants, release }); } finally { await embedder.close(); await audience.close(); }
}

/** connect, open the popup from the panel, approve as the owner; returns the connected message. */
async function connect(ctx, { owner, embedder, grants }) {
  await embedder.send({ type: 'connect', grants, label: 'Conformance' });
  const show = await embedder.next(m => m.type === 'show' || m.type === 'error' || m.type === 'connected', 15_000);
  check(show?.type === 'show' && show.reason === 'consent' && Number.isFinite(show.height), `connect must show the consent panel, got ${JSON.stringify(show)}`);
  const popupEvent = embedder.page.waitForEvent('popup', { timeout: 15_000 });
  await embedder.page.frameLocator('iframe').locator('button').first().click();
  const popup = await popupEvent;
  const approvalUrl = new URL(popup.url());
  check(approvalUrl.origin === ctx.origin, `the approval popup must be a top-level page of the service (§8), got ${approvalUrl.origin}`);
  const request = approvalUrl.hash.slice(1);
  const described = await ctx.call('POST', '/api/v1/enrollments/describe', { body: { request } });
  check(described.status === 200 && described.body.requested_by === embedder.origin && described.body.shared_origin === false, `the enrollment must say requested_by ${embedder.origin} and shared_origin false: ${describe(described)}`);
  const approved = await ctx.call('POST', '/api/v1/enrollments/approve', { auth: owner.authorization, body: { request } });
  check(approved.status === 200, `approving the frame's enrollment: ${describe(approved)}`);
  const connected = await embedder.next(m => m.type === 'connected' || m.type === 'error', 30_000);
  check(connected?.type === 'connected', `after approval the frame must send connected, got ${JSON.stringify(connected)}`);
  await popup.close().catch(() => {});
  return connected;
}

/** Send a request and collect its head, body and end (or its error). */
async function exchange(embedder, request) {
  await embedder.send({ type: 'request', ...request });
  const head = await embedder.next(m => m.id === request.id && (m.type === 'head' || m.type === 'error'), 15_000);
  if (head?.type !== 'head') return { error: head };
  await embedder.next(m => m.id === request.id && m.type === 'end', 15_000);
  const chunks = (await embedder.page.evaluate(id => window.log.filter(m => m.type === 'chunk' && m.id === id).map(m => new TextDecoder().decode(m.bytes)), request.id));
  return { head, body: chunks.join('') };
}

export const cases = [
  {
    id: 'frame.flow.connect', spec: 'spec/frame.md §5, §6.2, §8, §10', needs: 'browser',
    title: 'connect enrolls through a top-level popup; requests reach the audience signed and verifiable, and nothing secret reaches the embedder',
    async run(ctx) {
      await withSetup(ctx, 'fconn', async ({ owner, audience, embedder, grants }) => {
        const connected = await connect(ctx, { owner, embedder, grants });
        check(JSON.stringify(connected.audiences) === JSON.stringify([audience.name]), `connected.audiences must be [${audience.name}], got ${JSON.stringify(connected.audiences)}`);
        check(await embedder.next(m => m.type === 'hide', 5000), 'the frame must hide after connecting');
        const reply = await exchange(embedder, { id: 'r1', method: 'POST', url: `${audience.origin}/things?x=1`, headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
        check(reply.head?.status === 200, `a signed request: ${JSON.stringify(reply.error ?? reply.head)}`);
        const got = audience.seen.at(-1);
        check(got.verdict.ok, `the audience could not verify the request: ${got.verdict.code} ${got.verdict.message ?? ''}`);
        check(got.method === 'POST' && got.url === '/things?x=1' && got.body === '{"a":1}', 'the request reached the audience changed');
        check(got.origin === ctx.origin && got.referer === undefined && got.cookie === undefined, `the frame must send no referrer or cookie (origin ${got.origin}, referer ${got.referer}, cookie ${got.cookie})`);
        const names = Object.keys(reply.head.headers);
        check(names.every(name => name === name.toLowerCase()), 'response header names must be lower-case');
        for (const name of ['dpop-nonce', 'set-cookie', 'www-authenticate']) check(!names.includes(name), `the frame passed ${name} to the embedder`);
        check(reply.head.headers['x-cost-micros'] === '40', 'an exposed response header must be passed');
        check(reply.body === '{"ok":true}', `the body must pass unchanged, got ${reply.body}`);
        const log = JSON.stringify(await embedder.log());
        check(!JWS.test(log) && !log.includes(got.authorization.slice(4, 60)), 'a credential or proof reached the embedder');
        check(!log.includes('audience-nonce'), 'the audience\'s DPoP nonce reached the embedder');
        // Refusals once connected (§5.1).
        const refusals = [
          [{ id: 'x1', method: 'GET', url: 'https://example.com/' }, 'forbidden_destination'],
          [{ id: 'x2', method: 'GET', url: ctx.url('/api/v1/account') }, 'forbidden_destination'],
          [{ id: 'x3', method: 'GET', url: `${audience.origin}/`, headers: { Authorization: 'x' } }, 'forbidden_header'],
          [{ id: 'x4', method: 'OPTIONS', url: `${audience.origin}/` }, 'forbidden_destination'],
          [{ id: 'x5', method: 'GET', url: `${audience.origin}/`, body: 'x' }, 'forbidden_destination']
        ];
        for (const [request, code] of refusals) {
          const refused = await exchange(embedder, request);
          check(refused.error?.code === code, `${request.method} ${request.url}${request.headers ? ' with Authorization' : ''}${request.body ? ' with a body' : ''}: expected ${code}, got ${JSON.stringify(refused.error ?? refused.head)}`);
        }
        // A reload reuses the stored credential without asking (§6.2).
        await embedder.reload();
        await embedder.send({ type: 'connect', grants });
        const again = await embedder.next(m => m.type === 'connected' || m.type === 'show' || m.type === 'error', 15_000);
        check(again?.type === 'connected', `connect after a reload must reuse the credential, got ${JSON.stringify(again)}`);
      });
    }
  },
  {
    id: 'frame.flow.stream', spec: 'spec/frame.md §4, §5.3, §5.4', needs: 'browser',
    title: 'Streams arrive in chunks of at most 64 KiB; abort and disconnect end them upstream',
    async run(ctx) {
      await withSetup(ctx, 'fstream', async ({ owner, audience, embedder, grants }) => {
        await connect(ctx, { owner, embedder, grants });
        await embedder.send({ type: 'request', id: 's1', method: 'GET', url: `${audience.origin}/stream`, stream: true });
        check(await embedder.next(m => m.type === 'head' && m.id === 's1', 15_000), 'a stream must start with head');
        for (let i = 0; i < 3; i++) check(await embedder.next(m => m.type === 'chunk' && m.id === 's1', 5000), 'a stream must send chunks as bytes arrive');
        check((await embedder.log()).filter(m => m.type === 'chunk').every(m => m.bytes.byteLength <= 65536), 'a chunk was larger than 64 KiB');
        await embedder.send({ type: 'abort', id: 's1' });
        const aborted = await embedder.next(m => m.id === 's1' && m.type === 'error', 5000);
        check(aborted?.code === 'aborted', `abort must end with aborted, got ${JSON.stringify(aborted)}`);
        await new Promise(resolve => setTimeout(resolve, 500));
        check(audience.streams.at(-1).closed, 'abort must end the upstream request');
        await embedder.send({ type: 'request', id: 's2', method: 'GET', url: `${audience.origin}/stream`, stream: true });
        check(await embedder.next(m => m.type === 'head' && m.id === 's2', 15_000), 'a second stream must start');
        await embedder.send({ type: 'disconnect' });
        const ended = await embedder.next(m => m.id === 's2' && m.type === 'error', 5000);
        check(ended?.code === 'aborted', `disconnect must abort open requests, got ${JSON.stringify(ended)}`);
        await new Promise(resolve => setTimeout(resolve, 500));
        check(audience.streams.at(-1).closed, 'disconnect must end the upstream request');
        const late = await exchange(embedder, { id: 'late', method: 'GET', url: `${audience.origin}/` });
        check(late.error?.code === 'not_connected', `a request after disconnect must be not_connected, got ${JSON.stringify(late.error ?? late.head)}`);
      });
    }
  },
  {
    id: 'frame.flow.decline', spec: 'spec/frame.md §8', needs: 'browser',
    title: 'Declining in the panel ends connect with consent_declined, and nothing is issued',
    async run(ctx) {
      await withSetup(ctx, 'fdecl', async ({ owner, embedder, grants }) => {
        await embedder.send({ type: 'connect', grants });
        check((await embedder.next(m => m.type === 'show', 15_000))?.reason === 'consent', 'connect must show the consent panel');
        await embedder.page.frameLocator('iframe').locator('button').last().click();
        const declined = await embedder.next(m => m.type === 'error', 5000);
        check(declined?.code === 'consent_declined', `declining must end with consent_declined, got ${JSON.stringify(declined)}`);
        const listed = await ctx.call('GET', '/api/v1/credentials', { auth: owner.authorization });
        check(listed.status === 200 && listed.body.items.length === 0, 'declining issued a credential');
      });
    }
  },
  {
    id: 'frame.flow.forget', spec: 'spec/frame.md §8', needs: 'browser',
    title: 'forget, confirmed in a top-level page, revokes the credential everywhere and leaves the frame revoked',
    async run(ctx) {
      await withSetup(ctx, 'fforget', async ({ owner, audience, embedder, grants }) => {
        await connect(ctx, { owner, embedder, grants });
        check((await exchange(embedder, { id: 'f1', method: 'GET', url: `${audience.origin}/` })).head?.status === 200, 'a request before forget');
        const credential = audience.seen.at(-1).authorization.slice(4);
        await embedder.send({ type: 'forget' });
        const confirm = await embedder.next(m => m.type === 'show' && m.reason === 'confirm_forget', 5000);
        check(confirm, `forget must show confirm_forget; the frame sent ${JSON.stringify((await embedder.log()).map(m => m.type + (m.reason ? `:${m.reason}` : '')))}`);
        const popupEvent = embedder.page.waitForEvent('popup', { timeout: 15_000 });
        await embedder.page.frameLocator('iframe').locator('button').first().click();
        const popup = await popupEvent;
        check(new URL(popup.url()).origin === ctx.origin && /\/forget(\.html)?$/.test(new URL(popup.url()).pathname), `forget must open the top-level forget.html, got ${popup.url()}`);
        await popup.locator('button').first().click();
        const status = await embedder.next(m => m.type === 'status' && m.state === 'revoked', 15_000);
        check(status, 'after a confirmed forget the frame must send status revoked');
        const listed = await ctx.call('GET', '/api/v1/credentials', { auth: owner.authorization });
        check(listed.body.items.length === 1 && listed.body.items[0].state === 'revoked', `the credential must be revoked: ${describe(listed)}`);
        const after = await exchange(embedder, { id: 'f2', method: 'GET', url: `${audience.origin}/` });
        check(after.error?.code === 'revoked', `a request after forget must be revoked, got ${JSON.stringify(after.error ?? after.head)}`);
        let error = null;
        for (let waited = 0; waited <= 125_000 && !error; waited += 5_000) {
          try { await audience.verifier.verify(credential); await ctx.pause(5_000); } catch (caught) { error = caught; }
        }
        check(error?.code === 'revoked', `a relying site must see the forgotten credential revoked, got ${error?.code ?? 'a credential that still verifies'}`);
      });
    }
  }
];
