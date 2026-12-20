// A screen that shows a restaurant's menu. Nobody owns it as far as anyone here knows or cares: it holds
// a credential from the restaurant, which says what it may do, and that is all there is.
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/device-to-device/menu-example.mjs
import { createServer } from 'node:http';
import { createVerifier } from '@devicebasedauth/verify';
import { dba, enroll, listen, origin, owner, register } from './setup.mjs';

const SITE = 'menu.localhost'; const restaurant = owner('trattoria');
await restaurant('POST', '/dev/deposit', { amount_microdollars: 1_000_000 });
await register(restaurant, {
  name: SITE, namespace: 'menu', description: 'A restaurant menu', grantable_by: 'owner',
  catalog: [{ action: 'menu:show', description: 'Show the menu' }, { action: 'menu:turn', description: 'Turn the page on a screen' }]
});

// The screen was bought with an invitation in its box. It asks for exactly what that offers, and only the
// restaurant can approve it.
const offer = async grants => (await restaurant('POST', '/invitations', { aud: [SITE], grants })).invitation;
const screen = await enroll('screen', restaurant, ['--name', 'Screen by the door', '--invitation', await offer([{ actions: ['menu:show'] }])]);
console.log(`screen: may ${screen.grants[0].actions}, from ${screen.acct}, ${screen.home ? `owned by ${screen.home.acct}` : 'owner not stated'}`);

// The menu's server. It asks what the caller may do, never whose it is.
const verifier = createVerifier({ issuer: origin, audience: SITE });
const menu = createServer(async (req, res) => {
  const request = new Request(`http://${req.headers.host}${req.url}`, { headers: req.headers });
  const result = await verifier.verifyRequest(request, { action: 'menu:show' });
  res.writeHead(result.allow ? 200 : result.status).end(result.allow ? 'Page 1: antipasti' : result.code);
});
await new Promise(resolve => menu.listen(0, '127.0.0.1', resolve));
const url = `http://localhost:${menu.address().port}/menu`;
const show = async profile => (await fetch(url, { headers: Object.fromEntries((await dba(profile, ['headers', 'GET', url])).out.split('\n').map(line => line.split(/: (.*)/s, 2))) })).text();
console.log(`screen shows: ${await show('screen')}`);

// A waiter's tablet may turn the page on this screen and no other. It tells the screen directly, over the
// restaurant's network (here, this machine), and the screen checks for itself.
const tablet = async (profile, device) => enroll(profile, restaurant, ['--name', profile, '--invitation', await offer([{ actions: ['menu:turn'], resources: [`device:${device}`] }])]);
await tablet('tablet', screen.dk); await tablet('other-tablet', `dk_${'A'.repeat(43)}`);
for (const profile of ['tablet', 'other-tablet']) {
  const receiver = listen('screen', ['--audience', SITE, '--action', 'menu:turn', '--res', `device:${screen.dk}`, '--json']);
  const asked = await dba(profile, ['message', 'sign', '--act', 'menu:turn', '--res', `device:${screen.dk}`, '--to', `device:${screen.dk}`, '--body', '-'], { input: '{"page":2}' });
  const sent = await dba(profile, ['message', 'send', await receiver.url], { input: asked.out });
  if (!/^(Accepted|Refused)/.test(sent.out)) throw new Error(asked.all + sent.all);
  const heard = JSON.parse((await receiver.done).out);
  console.log(`${profile}: ${heard.allow ? `turns to page ${heard.claims.body.page}` : heard.code}`);
}
console.log(`tablet asks for the menu itself: ${await show('tablet')}`);
menu.close();
