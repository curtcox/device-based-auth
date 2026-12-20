// Two devices that prove to each other which device they are, with no server between them, and a
// server that proves which device answered a request (spec/peers.md). The laptop only talks to the
// portal it knows; the portal only lets in devices whose own credential says they may sign in.
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/device-peers.mjs
import { createPeer, createServerProof, createVerifier, credentialDeviceKeyId, decodeJws, verifyServerProof } from '@devicebasedauth/verify';
import { enrollDevice, signedRequest } from './device.mjs';

const origin = process.env.DBA_ORIGIN || 'https://devicebasedauth.org';
const ask = (name, action) => enrollDevice({ origin, aud: ['hashbin.org'], grants: [{ actions: [action] }], name });
const nameOf = device => `device:${credentialDeviceKeyId(decodeJws(device.credential).payload)}`;
const [portal, laptop, stranger] = [await ask('Peers sample portal', 'hashbin:balance:read'), await ask('Peers sample laptop', 'hashbin:content:write'), await ask('Peers sample stranger', 'hashbin:balance:read')];

const verifier = createVerifier({ issuer: origin, audience: 'hashbin.org' });
const thePortal = { names: [nameOf(portal)] };
const mayComeIn = { action: 'hashbin:content:write' };

/** `visitor` calls `host`. JSON stands in for whatever joins them: a socket, Bluetooth, a QR code. */
async function meet(title, visitor, host) {
  const carry = message => JSON.parse(JSON.stringify(message));
  const a = createPeer({ verifier, ...visitor, expect: thePortal });
  const b = createPeer({ verifier, ...host, expect: mayComeIn });
  const seen = await a.finish(carry(await b.answer(carry(a.hello()))));
  // Without `finish`, the visitor has not said who it is.
  const accepted = seen.allow ? await b.accept(carry(seen.finish)) : null;
  console.log(`${title}: visitor says ${seen.code}${accepted ? `, host says ${accepted.code}` : ''}`);
}
await meet('laptop calls portal', laptop, portal);
await meet('stranger calls portal', stranger, portal);
await meet('laptop calls an impostor', laptop, stranger);

// Over HTTP the laptop signs its request as always, and the portal adds two headers to its answer.
const url = 'https://hashbin.org/api/content';
const request = await signedRequest(laptop, 'POST', url);
const auth = await verifier.authenticateRequest(request);
const response = new Response('hello', { headers: await createServerProof({ ...portal, auth, url: request.url }) });
const server = await verifyServerProof(response.headers, { verifier, credential: laptop.credential, dpop: request.headers.get('DPoP'), url, expect: thePortal });
console.log(`answered by the portal: ${server.allow}`);
