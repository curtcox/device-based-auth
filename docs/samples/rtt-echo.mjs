// A site answering devices' timed round trips (net.server.latency, spec/net-server.md), and the
// check a device makes before sending its credential. The site signs an echo of the device's
// challenge with one of its audience's server keys; the device times the round trip and counts it
// only when the echo verifies. In production, register the public key as the audience's
// `server_keys` (PATCH /api/v1/audiences/:name); the CLI and browser SDK then read it from there.
//
//   node docs/samples/rtt-echo.mjs
import { createServer } from 'node:http';
import { generateKeyPair, exportPublicJwk, rttEcho, newRttChallenge, verifyRttEcho, serverRules, meetsServerRules, RTT_CHALLENGE_HEADER, RTT_ECHO_HEADER } from '@devicebasedauth/verify';

// The site's key. Keep the private key on the server (here it lives only in this process).
const { privateKey, publicKey } = await generateKeyPair(false);
const serverKeys = [{ ...await exportPublicJwk(publicKey), kid: 'srv-1' }];

/** The site: answer the challenge first, before any slow work, since the device times it all. */
const site = createServer(async (req, res) => {
  const request = new Request(`https://hashbin.org${req.url}`, { method: req.method, headers: req.headers });
  res.writeHead(200, { 'Content-Type': 'text/plain', ...await rttEcho(request, { privateKey, kid: 'srv-1' }) });
  res.end(req.method === 'HEAD' ? undefined : 'hello\n');
});
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${site.address().port}`;
console.log(`site answers ${RTT_CHALLENGE_HEADER} at ${base}`);

/**
 * The device: one timed HEAD, counted only when the echo is signed by a server key and names
 * this challenge, method and URL. `forge` stands in for a server that does not hold the key.
 */
async function time(keys, forge = false) {
  const challenge = newRttChallenge();
  const url = 'https://hashbin.org/';
  const started = performance.now();
  const response = await fetch(`${base}/`, { method: 'HEAD', headers: { [RTT_CHALLENGE_HEADER]: forge ? newRttChallenge() : challenge } });
  const elapsed = performance.now() - started;
  const ok = await verifyRttEcho(response.headers.get(RTT_ECHO_HEADER), { keys, challenge, method: 'HEAD', url });
  return ok ? Math.round(elapsed) : undefined;
}

// The device's credential says: only talk to hashbin.org while it answers within 500 ms.
const grants = [{ actions: ['hashbin:content:write'], net: { server: { latency: { max_rtt_ms: 500 } } } }];
const rules = serverRules(grants, 'hashbin');
const report = (label, rtt) => {
  const { ok, reasons } = meetsServerRules(rules, { rtt_ms: rtt });
  console.log(ok ? `ok   ${label}: answered within the limit` : `no   ${label}: ${reasons.flat().join(', ')}`);
};
report('signed echo', await time(serverKeys));
report('echo of another challenge', await time(serverKeys, true));
report('echo checked against another site\'s key', await time([{ ...serverKeys[0], kid: 'srv-2' }]));
site.close();
