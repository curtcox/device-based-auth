import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { verifyRoute } from './route.js';
import { verifyResponseRoute } from './response-route.js';
import { verifyRttEcho } from './server-net.js';
import { verifyCredential } from './credential.js';
import { createRttChallenger } from './rtt.js';
import { verifyAddressList } from './address-lists.js';
import { unb64u } from './jose.js';

// spec/vectors/net.json (task B10 N9): relay hops and server round-trip echoes. Other verifiers
// that check routes or echoes should pass the same cases.
const vectors = JSON.parse(readFileSync(new URL('../../../spec/vectors/net.json', import.meta.url)));
const fixture = JSON.parse(readFileSync(new URL('../../../spec/vectors/credentials.json', import.meta.url)));

/** As the vectors' description says: the relay's credential for devicebasedauth.org at the case's time, minus revoked cids. */
const verifyRelayFor = ({ revoked, now }) => async jws => {
  const { payload } = await verifyCredential(jws, { jwks: fixture.jwks, issuer: fixture.issuer, audience: 'devicebasedauth.org', now });
  if (revoked.includes(payload.cid)) throw new Error('revoked');
  return payload;
};

for (const item of vectors.routes) it(`route: ${item.name}`, async () => {
  expect(await verifyRoute({ ...item.input, verifyRelay: verifyRelayFor(item.input) })).toEqual(item.expected);
});

for (const item of vectors.response_routes) it(`response route: ${item.name}`, async () => {
  expect(await verifyResponseRoute({ ...item.input, verifyRelay: verifyRelayFor(item.input) })).toEqual(item.expected);
});

for (const item of vectors.echoes) it(`rtt echo: ${item.name}`, async () => {
  expect({ valid: await verifyRttEcho(item.echo, { keys: vectors.server_keys, ...item.input }) }).toEqual(item.expected);
});

const rttAt = ms => createRttChallenger({ secret: unb64u(vectors.rtt.secret), now: () => ms });
for (const item of vectors.rtt.issues) it(`rtt nonce issued: ${JSON.stringify(item.args)}`, async () => {
  expect(await rttAt(vectors.rtt.issued_ms).issue({ ...item.args, peer: item.args.peer ?? undefined })).toBe(item.nonce);
});
for (const item of vectors.rtt.checks) it(`rtt nonce checked: ${item.name}`, async () => {
  expect(await rttAt(item.input.now_ms).check(item.nonce, { jkt: item.input.jkt, peer: item.input.peer ?? undefined })).toEqual(item.expected);
});
for (const item of vectors.address_lists) it(`address list: ${item.name}`, async () => {
  expect(await verifyAddressList(item.jwt, { ...item.input, keys: fixture.jwks })).toEqual(item.expected);
});

it('covers a valid and a refused case of each kind', () => {
  expect(vectors.routes.some(r => r.expected.route) && vectors.routes.some(r => r.expected.route_error)).toBe(true);
  expect(vectors.response_routes.some(r => r.expected.route) && vectors.response_routes.some(r => r.expected.route_error)).toBe(true);
  expect(vectors.echoes.some(e => e.expected.valid) && vectors.echoes.some(e => !e.expected.valid)).toBe(true);
});
