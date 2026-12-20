// Bob's phone asks Alice's hidden portal to let in Bob's laptop. Two owners, three devices (the dba
// CLI), and a relay nobody has to trust.
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/device-to-device/portal-example.mjs
//   … with SUBETHA_ORIGIN=http://localhost:8790 DBA_ALICE=… SUBETHA_TOPIC=@her-handle/front-door
//   to go through SubEtha (npm run dev:joined), where the topic is in Alice's linked account.
import { dba, enroll, listen, origin, owner, register } from './setup.mjs';
import { startPortal } from './portal.mjs';
import { openRelay } from './relay.mjs';

const SITE = 'door.localhost'; const TOPIC = process.env.SUBETHA_TOPIC || '@alice/front-door';
const alice = owner(process.env.DBA_ALICE || 'alice'); const bob = owner('bob');
for (const account of [alice, bob]) await account('POST', '/dev/deposit', { amount_microdollars: 1_000_000 });

// 1. Alice's site: its users are devices, and only she grants its actions.
await register(alice, {
  name: SITE, namespace: 'door', description: 'A hidden portal', grantable_by: 'owner', sign_in_subject: 'device', redirect_uris: ['http://localhost:7000/callback'],
  catalog: [{ action: 'door:sign-in', description: 'Sign in' }, { action: 'door:login:request', description: 'Ask that a device be let in' }]
});
const offer = async grants => (await alice('POST', '/invitations', { aud: [SITE, ...(JSON.stringify(grants).includes('subetha:') ? ['subetha.us'] : [])], grants })).invitation;

// 2. Her server may read one topic. It holds the role "front door", which has room for one device.
const server = await enroll('portal', alice, ['--name', 'Portal server', '--invitation', await offer([{ actions: ['subetha:subscribe'], resources: [TOPIC] }])]);
const role = `role:${(await alice('POST', '/roles', { name: 'Front door', max_members: 1, members: [server.dk] })).id}`;

// 3. Bob's devices already belong to his account. Each also gets a credential from Alice, with the same
//    key, and says whose it is. The phone cannot sign in; it may only ask, and only for the laptop.
for (const name of ['phone', 'laptop']) await enroll(`bob-${name}`, bob, ['--name', `Bob's ${name}`, '--aud', 'hashbin.org', '--action', 'hashbin:balance:read']);
const laptop = await enroll('laptop', alice, ['--name', 'Guest laptop', '--link-home', 'bob-laptop', '--invitation', await offer([{ actions: ['door:sign-in'] }])]);
await enroll('phone', alice, ['--name', 'Guest phone', '--link-home', 'bob-phone', '--invitation', await offer([
  { actions: ['door:login:request'], resources: [`device:${laptop.dk}`] }, { actions: ['subetha:publish'], resources: [TOPIC] }
])]);
console.log(`Alice let in ${laptop.home.name}`);
console.log(`Bob granting it himself: ${await bob('POST', '/invitations', { aud: [SITE], grants: [{ actions: ['door:sign-in'] }] }).then(() => 'granted', error => error.code)}`);

const portal = await startPortal({ issuer: origin, audience: SITE, names: [`device:${server.dk}`, role] });
const relay = await openRelay();
/** Headers the CLI signs for one request of this device. */
const signed = async (profile, method, url) => Object.fromEntries((await dba(profile, ['headers', method, url])).out.split('\n').map(line => line.split(/: (.*)/s, 2)));
async function signIn(profile) {
  const response = await fetch(`${portal.url}/session`, { method: 'POST', headers: await signed(profile, 'POST', `${portal.url}/session`) });
  return { ...await response.json(), cookie: response.headers.get('Set-Cookie')?.split(';')[0] };
}
console.log(`phone signs in: ${(await signIn('phone')).code}`);
console.log(`laptop signs in: ${(await signIn('laptop')).code}`);

// 4. The phone asks. Its message names the topic it may be published at, so that posting it needs
//    nothing else: anyone could carry it there, and nowhere else at Alice's expense.
const asked = (await dba('phone', ['message', 'sign', '--act', 'door:login:request', '--res', `device:${laptop.dk}`, '--to', role, '--via', `subetha.us/${TOPIC}`])).out;
const sent = await fetch(`${relay.origin}/${TOPIC}`, { method: 'POST', body: asked });
if (!sent.ok) throw new Error(`The relay answered ${sent.status}: ${await sent.text()}`);

// 5. The server reads the topic and decides for itself.
const url = `${relay.origin}/${TOPIC}/json?poll=1`;
const lines = (await (await fetch(url, { headers: await signed('portal', 'GET', url) })).text()).trim().split('\n').map(line => JSON.parse(line)).filter(m => m.event === 'message');
const { message } = lines.at(-1);
console.log(`phone asks for the laptop: ${await portal.receive(message)}`);
console.log(`the relay repeats it: ${await portal.receive(message)}`);

// 6. Before it signs in, the laptop checks that this is the server Alice chose, and the server that the
//    laptop may sign in.
const door = listen('portal', ['--audience', SITE, '--action', 'door:sign-in']);
const met = await dba('laptop', ['peer', 'connect', await door.url, '--audience', SITE, '--peer', role]);
console.log(`laptop meets the server: ${met.code === 0 && (await door.done).code === 0 ? 'both accept' : met.all}`);
const { user, cookie } = await signIn('laptop');
const visit = async () => { const r = await fetch(portal.url, { headers: { Cookie: cookie } }); return r.ok ? 'welcome' : (await r.json()).code; };
console.log(`laptop signs in: ${user === laptop.dk ? await visit() : 'as somebody else'}`);

// 7. Bob takes the laptop back. He needs nothing from Alice: it is his device, and it said so.
await bob('DELETE', `/held/${laptop.acct}/${laptop.cid}`);
let now; for (const end = Date.now() + 90_000; (now = await visit()) === 'welcome' && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 1000));
console.log(`Bob gives up the laptop's access: ${now}`);
portal.close(); relay.close();
