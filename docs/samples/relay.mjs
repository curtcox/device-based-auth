// A relay in front of a service (spec/relays.md): a device's grant says its requests must arrive
// through the account's office gateway. The gateway is itself a device with a relay credential
// (a `dba:relay:forward` grant and the egress ranges it sends from, set when it is approved); it
// signs a hop for each request it forwards. The service verifies offline: the hops, the relay's
// credential, and that the last relay sent from inside its egress. `dba relay` is a ready-made
// relay; this one is written out to show what a hop is.
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/relay.mjs
// (approve the gateway with egress 127.0.0.0/8, then the device)
import { createServer } from 'node:http';
import { createVerifier, createProof, signHop, decodeJws } from '@devicebasedauth/verify';
import { enrollDevice } from './device.mjs';

const issuer = process.env.DBA_ORIGIN || 'https://devicebasedauth.org';
const listen = async server => { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return `http://127.0.0.1:${server.address().port}`; };
const peerOf = req => req.socket.remoteAddress.replace(/^::ffff:/, '');
const body = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return chunks.length ? Buffer.concat(chunks) : undefined; };

// 1. The gateway: a relay credential for devicebasedauth.org, allowed to forward to hashbin.org.
const gateway = await enrollDevice({ origin: issuer, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:relay:forward'], resources: ['hashbin.org'] }], name: 'Office gateway' });
const relayId = decodeJws(gateway.credential).payload.sub;

// 2. A device whose writes count only when they come through that gateway.
const device = await enrollDevice({ origin: issuer, aud: ['hashbin.org'], name: 'relay sample device', grants: [{ actions: ['hashbin:content:write'], net: { client: { route: { relays: [relayId] } } } }] });

// 3. The service: verifies each request, with the address it really came from.
const dba = createVerifier({ issuer, audience: 'hashbin.org' });
const service = createServer(async (req, res) => {
  const request = new Request(`https://hashbin.org${req.url}`, { method: req.method, headers: req.headers });
  const result = await dba.verifyRequest(request, { action: 'hashbin:content:write', location: { network: { ip: peerOf(req) } } });
  res.writeHead(result.allow ? 200 : result.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(result.allow ? { ok: true } : { code: result.code, reasons: result.reasons }));
});
const serviceUrl = await listen(service);

// 4. The gateway's relay: forward everything, adding a hop signed with the gateway's own key. The
//    hop names the address the request came from (`prev`) and the device's proof (by its hash).
const { jti: rcid } = decodeJws(gateway.credential).payload;
const relay = createServer(async (req, res) => {
  const hop = await signHop({ privateKey: gateway.privateKey, publicJwk: gateway.publicJwk, relay: relayId, rcid, prev: peerOf(req), proof: req.headers.dpop, n: 0 });
  const headers = { authorization: req.headers.authorization, dpop: req.headers.dpop, 'content-type': req.headers['content-type'] ?? 'application/octet-stream', 'DBA-Route': hop, 'DBA-Route-Credentials': gateway.credential };
  const response = await fetch(`${serviceUrl}${req.url}`, { method: req.method, headers, body: await body(req) });
  res.writeHead(response.status, { 'Content-Type': 'application/json' }).end(await response.text());
});
const relayUrl = await listen(relay);

/** The device's request, signed for hashbin.org, sent to `base` (the service itself, or the relay). */
async function send(label, base, extra = {}) {
  const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url: 'https://hashbin.org/api/content', credential: device.credential });
  const response = await fetch(`${base}/api/content`, { method: 'POST', headers: { Authorization: `DBA ${device.credential}`, DPoP: proof, ...await extra.headers?.(proof) }, body: 'hello' });
  const result = await response.json();
  console.log(response.ok ? `ALLOW ${label}` : `DENY  ${label}: ${response.status} ${result.code} ${JSON.stringify(result.reasons)}`);
}

await send('through the gateway', relayUrl);
await send('straight to the service', serviceUrl);
// A device cannot sign the gateway's hop: its key is not the one in the relay credential.
await send('with a hop the device signed itself', serviceUrl, { headers: async proof => ({
  'DBA-Route': await signHop({ privateKey: device.privateKey, publicJwk: device.publicJwk, relay: relayId, rcid, prev: '127.0.0.1', proof, n: 0 }),
  'DBA-Route-Credentials': gateway.credential
}) });
relay.close(); service.close();
