// @vitest-environment jsdom
// The owner's own vote on the Approvals page (^mp-owner-vote), against the real Worker with a software security key in the browser's place.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { closePage, named, openPage, press, until } from '../../test-utils/page.js';
import { call, setFunds, settle, testEnv } from '../../test-utils/env.js';
import { circleHelpers } from '../../test-utils/circles.js';
import { gateHelpers } from '../../test-utils/gates.js';
import { softAuthenticator } from '../../test-utils/authenticator.js';
import { b64u, unb64u } from '../../packages/verify/src/index.js';

let env, asked;
const ORIGIN = 'http://localhost:8787';
const { ready, inbox, answer } = circleHelpers(() => env);
const { asker } = gateHelpers(() => env);
beforeEach(async () => {
  env = await testEnv(); asked = null;
  for (const who of ['alice', 'bob', 'carol', 'operator']) await setFunds(env, who, 5_000_000);
  const gate = await ready(['bob', 'carol'], { n: 2, min_wait_s: 0, owner_votes: true });
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }]);
  await ask(); await settle(env);
});
afterEach(closePage);

async function open(key) {
  localStorage.setItem('dba-local-user', 'alice');
  openPage({ at: '/app.html#approvals', navigator: key ? answeredBy(key) : {}, worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); } });
  await import('./app.js');
}
const list = () => document.querySelector('#approval-list')?.textContent ?? '';

/** Alice's security key, registered. */
async function securityKey() {
  const key = await softAuthenticator();
  const made = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webauthn', label: 'My key' } })).body;
  await call(env, 'POST', `/api/v1/gates/${made.id}/activate`, { auth: 'alice', body: { registration: await key.register(made.setup.public_key, ORIGIN) } });
  return key;
}
/** The browser's question answered by `key`. */
const answeredBy = key => ({ credentials: { get: async ({ publicKey }) => {
  asked = publicKey;
  const r = await key.assert({ challenge: b64u(publicKey.challenge), rpId: publicKey.rpId }, ORIGIN);
  return { rawId: unb64u(r.credential_id), response: { clientDataJSON: unb64u(r.clientDataJSON), authenticatorData: unb64u(r.authenticatorData), signature: unb64u(r.signature) } };
} } });

it('votes with a security key, and then shows the vote', async () => {
  await open(await securityKey());
  await until(() => expect(named('Vote for')).toBeTruthy());
  press(named('Vote for'));
  await until(() => expect(list()).toContain('You voted for.'));
  expect(asked.userVerification).toBe('required');
  expect(list()).toContain('So far 1 for.');
  await answer('bob', (await inbox('bob'))[0].id, 'allow');
  expect((await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items[0].status).toBe('allowed');
});

it('votes against', async () => {
  await open(await securityKey());
  await until(() => expect(named('Vote against')).toBeTruthy());
  press(named('Vote against'));
  await until(() => expect(list()).toContain('denied'));
});

it('says a passkey is needed when the account has none', async () => {
  await open();
  await until(() => expect(list()).toContain('needs a passkey or security key: add one under Gates.'));
});
