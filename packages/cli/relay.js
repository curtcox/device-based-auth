import { createServer } from 'node:http';
import { signHop, routeFromHeaders, decodeJws } from '@devicebasedauth/verify';

/** Hop-by-hop headers a forwarding relay drops (RFC 9110 §7.6.1), plus ones fetch sets itself. */
const DROP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length']);

/** The address a socket reports, without the IPv4-mapped IPv6 prefix. */
export const peerAddress = socket => String(socket?.remoteAddress ?? '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');

/**
 * `dba relay` (B10 N5, spec/relays.md §3): a relay with this machine's device key and its relay
 * credential (one with relay egress and a dba:relay:forward grant). Inline: every request is
 * forwarded to `upstream` with this relay's hop appended to DBA-Route and its credential to
 * DBA-Route-Credentials. Tunnel: `GET /.well-known/dba-hop?ath=…&n=…` answers a hop for a device
 * that sends through a tunnel this machine carries ({ hop, credential }). `prev` is always the
 * address the request came from, never anything the device says.
 */
export function createRelay({ device, upstream, fetcher = fetch, now = () => Math.floor(Date.now() / 1000) }) {
  const { key, credential } = device;
  const payload = decodeJws(credential).payload;
  const hop = (fields) => signHop({ privateKey: key.privateKey, publicJwk: key.publicJwk, relay: payload.sub, rcid: payload.jti, now: now(), ...fields });
  const base = upstream ? new URL(upstream) : null;

  return async function handle(req, res) {
    const prev = peerAddress(req.socket);
    const url = new URL(req.url, 'http://relay.invalid');
    if (req.method === 'GET' && url.pathname === '/.well-known/dba-hop') {
      const ath = url.searchParams.get('ath'); const n = Number(url.searchParams.get('n') ?? 0);
      if (!/^[A-Za-z0-9_-]{43}$/.test(ath ?? '') || !Number.isSafeInteger(n) || n < 0 || n > 3) return send(res, 400, { error: 'ath must be the SHA-256 (base64url) of your DPoP proof; n your hop position (0–3)', code: 'invalid_request' });
      return send(res, 200, { hop: await hop({ prev, ath, n }), credential });
    }
    if (!base) return send(res, 404, { error: 'This relay only signs hops for its tunnel', code: 'not_found' });
    const proof = req.headers.dpop;
    if (typeof proof !== 'string' || !proof) return send(res, 400, { error: 'A request through this relay needs a DPoP proof', code: 'proof_required' });
    const carried = routeFromHeaders({ get: name => req.headers[name.toLowerCase()] }) ?? { hops: [], credentials: [] };
    if (carried.hops.length >= 4 || carried.hops.length !== carried.credentials.length) return send(res, 400, { error: 'Too many or mismatched relay hops', code: 'route_malformed' });
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (!DROP.has(name) && name !== 'dba-route' && name !== 'dba-route-credentials') headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    headers.set('DBA-Route', [...carried.hops, await hop({ prev, proof, n: carried.hops.length })].join(', '));
    headers.set('DBA-Route-Credentials', [...carried.credentials, credential].join(', '));
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    let response;
    try { response = await fetcher(new URL(req.url, base), { method: req.method, headers, body, redirect: 'manual' }); }
    catch { return send(res, 502, { error: 'The upstream did not answer', code: 'upstream_unavailable' }); }
    const out = {}; response.headers.forEach((value, name) => { if (!DROP.has(name)) out[name] = value; });
    res.writeHead(response.status, out).end(Buffer.from(await response.arrayBuffer()));
  };
}

function send(res, status, body) { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body)); }

/** Listen with createRelay's handler; resolves to { server, url }. */
export async function startRelay(options, { port = 0, host = '127.0.0.1' } = {}) {
  const server = createServer(createRelay(options));
  await new Promise(resolve => server.listen(port, host, resolve));
  return { server, url: `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}` };
}
