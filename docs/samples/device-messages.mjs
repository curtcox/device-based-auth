// One device asking another to do something, through a channel neither of them trusts. The sender
// signs a message; whoever carries it can read it, drop it or repeat it, but cannot change it or
// use it for anything else. The receiver checks it offline (spec/messages.md).
//
//   DBA_ORIGIN=http://localhost:8787 node docs/samples/device-messages.mjs
import { createMessage, createVerifier, credentialDeviceKeyId, decodeJws } from '@devicebasedauth/verify';
import { enrollDevice } from './device.mjs';

const issuer = process.env.DBA_ORIGIN || 'https://devicebasedauth.org';
const ask = (name, actions) => enrollDevice({ origin: issuer, aud: ['hashbin.org'], grants: [{ actions }], name });
const nameOf = device => `device:${credentialDeviceKeyId(decodeJws(device.credential).payload)}`;

const phone = await ask('Messages sample phone', ['hashbin:content:write']);
const display = await ask('Messages sample display', ['hashbin:balance:read']);

// The phone asks this display, and no other, to show a document. Send the message with the
// credential that signed it, any way you like: here, a list standing in for a chat channel.
const channel = [];
const send = async (act, to = nameOf(display)) => channel.push(JSON.stringify({
  message: await createMessage({ ...phone, act, to, res: 'menu-1', body: { page: 2 } }),
  credential: phone.credential
}));
await send('hashbin:content:write');
channel.push(channel[0]); // The channel delivers it twice.
await send('hashbin:content:delete');
await send('hashbin:content:write', 'hashbin.org');

// The display. `audience` is the site whose actions it carries out; `names` is who it is.
const dba = createVerifier({ issuer, audience: 'hashbin.org', names: [nameOf(display)] });
const actions = { 'hashbin:content:write': ({ resource, claims }) => console.log(`DO     ${resource}, page ${claims.body.page}`) };
for (const line of channel) {
  const { message, credential } = JSON.parse(line);
  const result = await dba.verifyMessage(message, credential);
  // The sender chose the action: carry out only the ones you know.
  if (result.allow && Object.hasOwn(actions, result.action)) actions[result.action](result);
  else console.log(`REFUSE ${result.code}`);
}
