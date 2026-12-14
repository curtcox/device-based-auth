// A device that may talk to a site only through its owner's relay (net.server.route,
// done/server_routes.md). The office gateway is a relay device (`dba relay --upstream SITE`); for a
// request carrying DBA-Route-Challenge it signs a response hop naming the challenge, the site's URL
// and the address it connected to. Before the device sends its credential, it sends a HEAD with a
// challenge through the gateway and checks the hops: the relay's credential, its account, the
// challenge, the URL, and that the address the gateway reached is one the grant allows.
// `dba curl --dba-relay=URL` does all of this; this sample shows the calls.
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/server-route.mjs
// (approve the gateway with egress 127.0.0.0/8, then the device)
import { createServer } from 'node:http';
import { createVerifier, decodeJws, newRouteChallenge, responseRouteFromHeaders, verifyResponseRoute, meetsServerRules, serverRules, ROUTE_CHALLENGE_HEADER } from '@devicebasedauth/verify';
import { startRelay } from '@devicebasedauth/cli/relay.js';
import { enrollDevice } from './device.mjs';

const issuer = process.env.DBA_ORIGIN || 'https://devicebasedauth.org';

// 1. The gateway: a relay credential for devicebasedauth.org, allowed to forward to hashbin.org.
const gateway = await enrollDevice({ origin: issuer, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:relay:forward'], resources: ['hashbin.org'] }], name: 'Office gateway' });
const relayId = decodeJws(gateway.credential).payload.sub;

// 2. A device that may write to hashbin.org only through that gateway, reaching the site at 127.0.0.0/8.
const device = await enrollDevice({ origin: issuer, aud: ['hashbin.org'], name: 'server route sample device', grants: [{ actions: ['hashbin:content:write'], net: { server: { route: { relays: [relayId] }, addresses: { cidrs: ['127.0.0.0/8'] } } } }] });
const { acct } = decodeJws(device.credential).payload;

// 3. The site (a stand-in for hashbin.org on this machine), and the gateway's relay in front of it.
const site = createServer((req, res) => res.writeHead(200).end());
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
const siteUrl = `http://127.0.0.1:${site.address().port}`;
const relay = await startRelay({ device: { key: { privateKey: gateway.privateKey, publicJwk: gateway.publicJwk }, credential: gateway.credential }, upstream: siteUrl });

// 4. The device's check: a HEAD through `via` with a fresh challenge; the hops must name it and the site.
const relays = createVerifier({ issuer, audience: 'devicebasedauth.org' });
const rules = serverRules(decodeJws(device.credential).payload.grants, 'hashbin');
async function check(label, via) {
  const url = `${siteUrl}/api/content`;
  const chal = newRouteChallenge();
  const response = await fetch(`${via}/api/content`, { method: 'HEAD', headers: { [ROUTE_CHALLENGE_HEADER]: chal } });
  const carried = responseRouteFromHeaders(response.headers) ?? { hops: [], credentials: [] };
  const route = await verifyResponseRoute({ ...carried, chal, method: 'HEAD', url, audience: 'hashbin.org', account: acct, verifyRelay: async jws => (await relays.verify(jws, { aud: 'devicebasedauth.org' })).payload });
  const result = meetsServerRules(rules, route);
  console.log(result.ok ? `SEND  ${label}` : `HOLD  ${label}: ${result.reasons.flat().join(', ')}`);
}

await check('through the gateway', relay.url);
await check('straight to the site', siteUrl);
relay.server.close(); site.close();
