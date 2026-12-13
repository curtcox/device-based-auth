import { it, expect, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { generateKeyPair, exportPublicJwk, signJws, decodeJws, sha256b64u } from '@devicebasedauth/verify';
import { startRelay, peerAddress } from './relay.js';

// `dba relay` (B10 N5): inline forwarding appends a hop; the tunnel endpoint answers one.

const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function relayDevice(sub) {
  const pair = await generateKeyPair(false);
  const publicJwk = await exportPublicJwk(pair.publicKey);
  const credential = await signJws({ typ: 'dba-device+jwt' }, { sub, jti: `crd_${sub}.1`, device: { relay: { egress: ['127.0.0.0/8'] } } }, pair.privateKey);
  return { key: { privateKey: pair.privateKey, publicJwk }, credential };
}

async function upstream() {
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.headers); res.writeHead(201, { 'X-Up': 'yes' }).end('made'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

it('forwards with a signed hop, and a second relay appends the next one', async () => {
  const up = await upstream();
  const second = await startRelay({ device: await relayDevice('dev_RELAY2'), upstream: up.url }); servers.push(second.server);
  const first = await startRelay({ device: await relayDevice('dev_RELAY1'), upstream: second.url }); servers.push(first.server);
  const proof = 'eyJhbGciOiJFUzI1NiJ9.e30.c2ln';
  const response = await fetch(`${first.url}/api/content`, { method: 'POST', headers: { DPoP: proof, Authorization: 'DBA x' }, body: 'hello' });
  expect(response.status).toBe(201);
  expect(response.headers.get('x-up')).toBe('yes');
  const headers = up.seen[0];
  expect(headers.authorization).toBe('DBA x');
  const hops = headers['dba-route'].split(', ').map(h => decodeJws(h));
  expect(hops.map(h => [h.header.typ, h.payload.relay, h.payload.n, h.payload.prev])).toEqual([['dba-hop+jwt', 'dev_RELAY1', 0, '127.0.0.1'], ['dba-hop+jwt', 'dev_RELAY2', 1, '127.0.0.1']]);
  expect(hops[0].payload.ath).toBe(await sha256b64u(proof));
  expect(headers['dba-route-credentials'].split(', ')).toHaveLength(2);
});

it('answers a tunnel hop, and refuses requests without a proof or with a bad ath', async () => {
  const relay = await startRelay({ device: await relayDevice('dev_TUNNEL') }); servers.push(relay.server);
  const ath = await sha256b64u('proof');
  const answered = await (await fetch(`${relay.url}/.well-known/dba-hop?ath=${ath}&n=0`)).json();
  expect(decodeJws(answered.hop).payload).toMatchObject({ relay: 'dev_TUNNEL', ath, n: 0, prev: '127.0.0.1' });
  expect((await fetch(`${relay.url}/.well-known/dba-hop?ath=short`)).status).toBe(400);
  expect((await fetch(`${relay.url}/x`)).status).toBe(404);
  const up = await upstream();
  const inline = await startRelay({ device: await relayDevice('dev_INLINE'), upstream: up.url }); servers.push(inline.server);
  expect((await fetch(`${inline.url}/x`)).status).toBe(400);
});

it('reports IPv4-mapped peers as IPv4', () => {
  expect(peerAddress({ remoteAddress: '::ffff:192.0.2.7' })).toBe('192.0.2.7');
  expect(peerAddress({ remoteAddress: '2001:db8::1' })).toBe('2001:db8::1');
});
