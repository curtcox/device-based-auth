// Devices that sign in to a site as themselves (spec/device-sign-in.md): the laptop was let in and
// is a user; the phone may only ask that somebody else be let in. The site is a few lines of
// OpenID Connect. Registering it here stands in for doing so once in the dashboard.
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/device-sign-in.mjs
import { createOidcClient, createProof } from '@devicebasedauth/verify';
import { enrollDevice } from './device.mjs';

const origin = process.env.DBA_ORIGIN || 'http://localhost:8787';
const SITE = 'portal.localhost'; const redirectUri = 'http://localhost:7000/callback';
if (new URL(origin).hostname !== 'localhost') throw new Error('This sample registers a local site, so it needs a local server');
const registered = await fetch(`${origin}/api/v1/audiences`, {
  method: 'POST', headers: { Authorization: 'LocalDev sample-owner', 'Content-Type': 'application/json' },
  body: JSON.stringify({
    name: SITE, namespace: 'portal', description: 'A hidden portal', redirect_uris: [redirectUri], sign_in_subject: 'device',
    catalog: [{ action: 'portal:sign-in', description: 'Sign in to the portal' }, { action: 'portal:login:request', description: 'Ask that a device be let in' }]
  })
});
if (!registered.ok && registered.status !== 409) throw new Error((await registered.json()).error);

const site = createOidcClient({ clientId: SITE, redirectUri, issuer: origin });

/** POST signed JSON; a server that just started asks once for a proof carrying its nonce (RFC 9449 §8). */
async function post(device, url, data, nonce) {
  const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: device.credential, nonce });
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `DBA ${device.credential}`, DPoP: proof, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const answer = await response.json();
  if (answer.code === 'use_dpop_nonce' && !nonce) return post(device, url, data, answer.dpop_nonce);
  if (!response.ok) throw new Error(`${answer.error} (${answer.code})`);
  return answer;
}

async function signIn(device) {
  const { url, state } = await site.begin(); // the site keeps state, and sends the browser to url
  const request = Object.fromEntries(new URL(url).searchParams);
  const { redirect, denied } = await post(device, `${origin}/api/v1/device-sign-in`, request); // what dba sign-in URL does
  if (denied) return `refused: ${denied}`;
  const user = await site.finish(new URL(redirect).searchParams, state); // at the site's callback
  return user.sub;
}

const ask = (name, action) => enrollDevice({ origin, aud: [SITE], grants: [{ actions: [action] }], name });
const laptop = await ask('Portal sample laptop', 'portal:sign-in');
const desktop = await ask('Portal sample desktop', 'portal:sign-in');
const phone = await ask('Portal sample phone', 'portal:login:request');

const user = await signIn(laptop);
console.log(`laptop: signed in as ${user}`);
console.log(`laptop again: ${await signIn(laptop) === user ? 'the same user' : 'another user'}`);
console.log(`desktop, let in by the same account: ${await signIn(desktop) === user ? 'the same user' : 'another user'}`);
console.log(`phone: ${await signIn(phone)}`);
