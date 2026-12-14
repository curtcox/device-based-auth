// A relying party enforcing a grant's network rules offline (done/network_constraints.md): where a
// request comes from (net.client.addresses) and how fast the device answers (net.client.latency).
// The site runs a plain Node HTTP server, takes the client's address from the socket (never from
// a header the client could set), and lets the verifier time the device with a DPoP nonce.
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/verify-net.mjs
import { createServer } from 'node:http';
import { createVerifier, createProof } from '@devicebasedauth/verify';
import { enrollDevice } from './device.mjs';

const issuer = process.env.DBA_ORIGIN || 'https://devicebasedauth.org';

// rtt.secret keys the timed nonces (32 random bytes; keep it stable across restarts and replicas).
const dba = createVerifier({ issuer, audience: 'hashbin.org', rtt: { secret: crypto.getRandomValues(new Uint8Array(32)) } });

/** The site: verify, then answer 200, or the refusal with any headers the verifier asks for. */
const site = createServer(async (req, res) => {
  const url = `https://hashbin.org${req.url}`;
  const request = new Request(url, { method: req.method, headers: req.headers });
  // The address the connection really comes from. IPv4 on a dual-stack socket reads ::ffff:a.b.c.d.
  const ip = req.socket.remoteAddress.replace(/^::ffff:/, '');
  const action = req.method === 'DELETE' ? 'hashbin:content:delete' : 'hashbin:content:write';
  const result = await dba.verifyRequest(request, { action, location: { network: { ip } } });
  res.writeHead(result.allow ? 200 : result.status, { 'Content-Type': 'application/json', ...result.headers });
  res.end(JSON.stringify(result.allow ? { ok: true } : { code: result.code, reasons: result.reasons }));
});
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${site.address().port}`;

// Writing: only from this machine's loopback, and only from a device answering within 1000 ms.
// Deleting: only from 203.0.113.0/24, which this machine is not.
const device = await enrollDevice({
  origin: issuer, aud: ['hashbin.org'], name: 'verify-net sample',
  grants: [
    { actions: ['hashbin:content:write'], net: { client: { addresses: { cidrs: ['127.0.0.0/8', '::1/128'] }, latency: { max_rtt_ms: 1000 } } } },
    { actions: ['hashbin:content:delete'], net: { client: { addresses: { cidrs: ['203.0.113.0/24'] } } } }
  ]
});

/**
 * What a device does: sign, send, and answer timed challenges (401 use_dpop_nonce) by signing
 * again with the nonce, at most five times. `delay` stands in for a slow key (a TPM, say).
 */
async function call(method, path, { headers = {}, delay = 0 } = {}) {
  let nonce;
  for (let attempt = 0; attempt <= 5; attempt++) {
    if (nonce && delay) await new Promise(resolve => setTimeout(resolve, delay));
    const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method, url: `https://hashbin.org${path}`, credential: device.credential, nonce });
    const response = await fetch(`${base}${path}`, { method, headers: { ...headers, Authorization: `DBA ${device.credential}`, DPoP: proof } });
    const body = await response.json();
    if (response.status === 401 && body.code === 'use_dpop_nonce') { nonce = response.headers.get('DPoP-Nonce'); continue; }
    return { status: response.status, body, timed: Boolean(nonce) };
  }
  throw new Error('too many challenges');
}

const show = (label, { status, body, timed }) => console.log(status === 200
  ? `ALLOW ${label}${timed ? ' (timed)' : ''}`
  : `DENY  ${label}: ${status} ${body.code} ${JSON.stringify(body.reasons)}`);

show('write from loopback', await call('POST', '/api/content'));
show('write from a slow device', await call('POST', '/api/content', { delay: 1500 }));
show('delete from loopback', await call('DELETE', '/api/content/abc'));
// A client claiming another address in a proxy header gets nowhere: the site reads the socket.
show('delete claiming 203.0.113.7', await call('DELETE', '/api/content/abc', { headers: { 'CF-Connecting-IP': '203.0.113.7', 'X-Forwarded-For': '203.0.113.7' } }));

site.close();
