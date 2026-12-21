import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { signHop, routeFromHeaders, decodeJws, routeChallengeOf, signResponseHop, ROUTE_RESPONSE_HEADER, ROUTE_RESPONSE_CREDENTIALS_HEADER, ROUTE_DEPTH_HEADER } from '@devicebasedauth/verify';

/** Hop-by-hop headers a forwarding relay drops (RFC 9110 §7.6.1), plus ones it sets itself. */
const DROP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length']);
const ROUTE_HEADERS = new Set(['dba-route', 'dba-route-credentials', 'dba-route-depth']);

/** The address a socket reports, without the IPv4-mapped IPv6 prefix. */
export const peerAddress = socket => String(socket?.remoteAddress ?? '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');

/**
 * Forward one request and answer { status, headers, body, address }: `address` is the one this
 * machine connected to (an HTTPS upstream's certificate was checked for its host name first), which
 * a response hop records as `upstream`.
 */
export function forward(url, { method, headers, body }) {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, { method, headers: Object.fromEntries(headers) }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), address: peerAddress(res.socket) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('upstream timeout')));
    req.end(body);
  });
}

const isDepth = n => Number.isSafeInteger(n) && n >= 0 && n <= 3;
const listed = value => String(value ?? '').split(',').map(s => s.trim()).filter(Boolean);

/** Why a request is not forwarded, as [message, code], or null. */
function refusal({ chal, depth, proof, carried }) {
  // A route check (a challenge without a credential) needs no proof; anything else does.
  if (!proof && !chal) return ['A request through this relay needs a DPoP proof', 'proof_required'];
  if (!isDepth(depth)) return ['Too many relays on this route', 'route_malformed'];
  if (carried.hops.length >= 4 || carried.hops.length !== carried.credentials.length) return ['Too many or mismatched relay hops', 'route_malformed'];
  return null;
}

/** What a request says about its route so far. */
const routeOf = req => ({
  chal: routeChallengeOf({ 'dba-route-challenge': req.headers['dba-route-challenge'] }),
  depth: Number(req.headers['dba-route-depth'] ?? 0),
  proof: req.headers.dpop,
  carried: routeFromHeaders({ get: name => req.headers[name.toLowerCase()] }) ?? { hops: [], credentials: [] }
});

async function readBody(req) {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

/** A device behind a tunnel this machine carries asks for the hop to add itself. */
async function answerHop(res, params, { hop, credential, prev }) {
  const ath = params.get('ath'); const n = Number(params.get('n') ?? 0);
  if (!/^[A-Za-z0-9_-]{43}$/.test(ath ?? '') || !isDepth(n)) return reply(res, 400, { error: 'ath must be the SHA-256 (base64url) of your DPoP proof; n your hop position (0–3)', code: 'invalid_request' });
  return reply(res, 200, { hop: await hop({ prev, ath, n }), credential });
}

/**
 * `dba relay` (B10 N5, spec/relays.md §3): a relay with this machine's device key and its relay
 * credential (one with relay egress and a dba:relay:forward grant). Inline: every request is
 * forwarded to `upstream` with this relay's hop appended to DBA-Route and its credential to
 * DBA-Route-Credentials. A request carrying DBA-Route-Challenge (net.server.route,
 * done/server_routes.md) also gets a response hop, put first in DBA-Route-Response. Tunnel:
 * `GET /.well-known/dba-hop?ath=…&n=…` answers a hop for a device that sends through a tunnel
 * this machine carries ({ hop, credential }). `prev` is always the address the request came
 * from, never anything the device says.
 */
export function createRelay({ device, upstream, send = forward, now = () => Math.floor(Date.now() / 1000) }) {
  const { key, credential } = device;
  const payload = decodeJws(credential).payload;
  const signer = { privateKey: key.privateKey, publicJwk: key.publicJwk, relay: payload.sub, rcid: payload.jti };
  const hop = fields => signHop({ ...signer, now: now(), ...fields });
  const base = upstream ? new URL(upstream) : null;

  /** The request's headers, with this relay's hop added to its route. */
  async function onwardHeaders(req, { chal, depth, proof, carried }, prev) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (!DROP.has(name) && !ROUTE_HEADERS.has(name)) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    if (proof) {
      headers.set('DBA-Route', [...carried.hops, await hop({ prev, proof, n: carried.hops.length })].join(', '));
      headers.set('DBA-Route-Credentials', [...carried.credentials, credential].join(', '));
    }
    if (chal) headers.set(ROUTE_DEPTH_HEADER, String(depth + 1));
    return headers;
  }

  /** The upstream's headers, with this relay's response hop first when the device asked for one. */
  async function returnHeaders(response, { chal, depth }, { method, target, prev }) {
    const out = {};
    for (const [name, value] of Object.entries(response.headers)) if (!DROP.has(name)) out[name] = value;
    if (!chal) return out;
    const mine = await signResponseHop({ ...signer, n: depth, chal, method, url: target.href, prev, upstream: response.address, status: response.status, now: now() });
    for (const [name, own] of [[ROUTE_RESPONSE_HEADER, mine], [ROUTE_RESPONSE_CREDENTIALS_HEADER, credential]]) {
      delete out[name.toLowerCase()];
      out[name] = [own, ...listed(response.headers[name.toLowerCase()])].join(', ');
    }
    return out;
  }

  return async function handle(req, res) {
    const prev = peerAddress(req.socket);
    const url = new URL(req.url, 'http://relay.invalid');
    if (req.method === 'GET' && url.pathname === '/.well-known/dba-hop') return answerHop(res, url.searchParams, { hop, credential, prev });
    if (!base) return reply(res, 404, { error: 'This relay only signs hops for its tunnel', code: 'not_found' });
    const route = routeOf(req);
    const refused = refusal(route);
    if (refused) return reply(res, 400, { error: refused[0], code: refused[1] });
    const headers = await onwardHeaders(req, route, prev);
    const body = await readBody(req);
    const target = new URL(req.url, base);
    let response;
    try { response = await send(target, { method: req.method, headers, body }); }
    catch { return reply(res, 502, { error: 'The upstream did not answer', code: 'upstream_unavailable' }); }
    res.writeHead(response.status, await returnHeaders(response, route, { method: req.method, target, prev })).end(response.body);
  };
}

function reply(res, status, body) { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body)); }

/** Listen with createRelay's handler; resolves to { server, url }. */
export async function startRelay(options, { port = 0, host = '127.0.0.1' } = {}) {
  const server = createServer(createRelay(options));
  await new Promise(resolve => server.listen(port, host, resolve));
  return { server, url: `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}` };
}
