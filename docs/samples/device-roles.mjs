// A job that exactly one device does at a time. The owner keeps a role, "portal monitors", with room
// for one device; whoever asks for the job to be done names the role, not the device, and each
// server checks the published role to learn whether the job is its own (spec/roles.md).
//
//   DBA_ORIGIN=http://localhost:8787 DBA_API_KEY=… node docs/samples/device-roles.mjs
import { createMessage, createVerifier, credentialDeviceKeyId, decodeJws } from '@devicebasedauth/verify';
import { enrollDevice } from './device.mjs';

const origin = process.env.DBA_ORIGIN || 'https://devicebasedauth.org';
const auth = process.env.DBA_API_KEY ? `ApiKey ${process.env.DBA_API_KEY}` : `LocalDev ${process.env.DBA_SAMPLE_OWNER || 'sample-owner'}`;
async function owner(method, path, body) {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ok: response.ok, ...await response.json() };
}
const keyId = device => credentialDeviceKeyId(decodeJws(device.credential).payload);
const ask = (name, resources) => enrollDevice({ origin, aud: ['hashbin.org'], name, grants: [{ actions: ['hashbin:content:write'], ...(resources ? { resources } : {}) }] });

const [main, spare, laptop, stranger] = [await ask('Roles sample main server'), await ask('Roles sample spare server'), await ask('Roles sample laptop'), await ask('Roles sample other laptop')];
const monitors = await owner('POST', '/roles', { name: 'Portal monitors', max_members: 1, members: [keyId(main)] });
const laptops = await owner('POST', '/roles', { name: 'Laptops', max_members: 10, members: [keyId(laptop)] });

// The role is full, so nothing else can take the job until the owner removes the main server.
const added = await owner('PUT', `/roles/${monitors.id}/members/${keyId(spare)}`);
console.log(`add spare: ${added.ok ? 'added' : added.code}`);

// The phone may ask for any device in "Laptops", today's and tomorrow's. It asks the role, not a server.
const phone = await ask('Roles sample phone', [`role:${laptops.id}`]);
const request = async device => ({ credential: phone.credential, message: await createMessage({ ...phone, act: 'hashbin:content:write', res: `device:${keyId(device)}`, to: `role:${monitors.id}` }) });

async function serve(name, self, { message, credential }) {
  const me = `device:${keyId(self)}`;
  const reader = createVerifier({ issuer: origin, audience: 'hashbin.org' });
  const role = await reader.readRole(monitors.id, (await reader.verify(credential)).payload);
  const names = role?.members.includes(keyId(self)) ? [me, `role:${monitors.id}`] : [me];
  const result = await createVerifier({ issuer: origin, audience: 'hashbin.org', names }).verifyMessage(message, credential);
  console.log(`${name}: ${result.allow ? 'LET IN' : `REFUSE ${result.code}`}`);
}
await serve('main server, laptop', main, await request(laptop));
await serve('main server, stranger', main, await request(stranger));
await serve('spare server, laptop', spare, await request(laptop));
