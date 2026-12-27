// @vitest-environment jsdom
// Identity gates on the dashboard (^mp-identity-gate), against the real Worker: made and joined on My circle, answered on Approvals by this browser's device.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appears, closePage, fakeDevice, named, openPage, press, shown, type, until } from '../../test-utils/page.js';
import { call, newDevice, enroll, setFunds, settle, testEnv } from '../../test-utils/env.js';
import { gateHelpers } from '../../test-utils/gates.js';
import { identityHelpers } from '../../test-utils/identity.js';
import { createStatement } from '../../packages/verify/src/index.js';

let env;
const { identityGate, confirmer, invite, circle, activate } = identityHelpers(() => env);
const { asker } = gateHelpers(() => env);
beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'bob', 'carol', 'operator']) await setFunds(env, who, 5_000_000);
});
afterEach(closePage);

/** Open the dashboard as `who`: signed in without a device, or as `device`, whose requests and statements are really signed. */
async function open(at, who = 'alice', device) {
  if (!device) localStorage.setItem('dba-local-user', who);
  const page = openPage({ at: `/app.html${at}`, devices: device ? { dashboard: device } : {}, worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); } });
  await import('./app.js');
  return page;
}
async function browserDevice(account) {
  const key = await newDevice();
  const { credential } = (await enroll(env, account, key, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }], name: 'This browser' })).approve.body;
  return fakeDevice({
    payload: { acct: account, aud: ['devicebasedauth.org'], device: { name: 'This browser' } }, actions: ['dba:session'],
    headers: (method, url) => key.headers(method, new URL(url, 'https://devicebasedauth.org').pathname, credential),
    signStatement: ({ aud, payload }) => createStatement({ privateKey: key.privateKey, publicJwk: key.publicJwk, credential, aud, payload })
  });
}
/** A request of alice's that waits for `gate`. */
async function asked(gate) {
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 3600 }] } }]);
  const { gate_request } = await ask(undefined, 'doc-1'); await settle(env);
  return { ask: () => ask(undefined, 'doc-1'), words: gate_request.words.join(' ') };
}

it('makes a group of people who confirm, and says what they do', async () => {
  const page = await open('#circle');
  await appears('#identity-create');
  type('#identity-create [name="n"]', '2'); type('#identity-create [name="min_people"]', '1');
  press('#identity-create button');
  await until(() => expect(page.address.hash).toMatch(/^#circle\/gate_/));
  expect(await circle(page.address.hash.slice('#circle/'.length))).toMatchObject({ kind: 'identity', label: 'People who know me', n: 2, min_people: 1 });
  window.dispatchEvent(new Event('hashchange'));
  await until(() => expect(shown('#owned-circle').textContent).toContain('2 people must confirm that it is really you, at least 1 of them people and not software agents. One “not them” stops the request.'));
});

it('announces a lower number of confirmations, and offers no votes or waits', async () => {
  const id = await identityGate({ bob: 'person', carol: 'person' }, { n: 2 });
  await open(`#circle/${id}`);
  await appears('#circle-policy');
  expect(document.querySelector('#circle-policy [name="on_deny"]')).toBeNull();
  type('#circle-policy [name="n"]', '1'); type('#circle-policy [name="min_people"]', '1');
  press('#circle-policy button');
  await until(() => expect(shown('#circle-review').textContent).toContain('1 person must confirm that it is really you.'));
  press(named('Announce this change'));
  await appears('#circle-pending');
});

it('says before joining that this confirms who someone is, and joins as that', async () => {
  const { id } = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'identity', label: 'Who knows Alice' } })).body;
  const { token } = await invite(id, 'bob', 'person');
  await open(`#circle-join/${encodeURIComponent(token)}`, 'bob');
  await appears('#join-identity');
  expect(shown('#join-identity').textContent).toContain('confirm who someone is, not to approve what they do');
  press(named('Join this circle'));
  await until(async () => expect((await circle(id)).members).toMatchObject([{ account: 'bob', as: 'person' }]));
  await activate(id);
});

it('asks the question with the words, takes "it is them" signed by this device, and tells the site', async () => {
  const { ask, words } = await asked(await identityGate({ bob: 'person' }));
  await open('#approvals', 'bob', await browserDevice('bob'));
  await appears('[data-identity]');
  const card = shown('[data-identity]');
  expect(card.textContent).toContain('Is it really alice?'); expect(card.textContent).toContain('hashbin:content:delete on doc-1 at hashbin.org'); expect(card.textContent).toContain(words);
  expect(card.textContent).toContain('place a call yourself to a number you already have. Do not use a call or message you received');
  expect(shown('#group-invites').textContent).toContain('No group invites are waiting.');
  type('[data-identity] [name="method"]', 'call_back');
  press(named('I checked, it is them'));
  await until(() => expect(shown('#flash').textContent).toContain('Your check is recorded.'));
  await until(async () => expect(await ask()).toMatchObject({ allow: true, gates: [{ kind: 'identity', checked: [{ method: 'call_back' }] }] }));
});

it('takes a "not them" from a browser that is no device, and says why it cannot take the rest', async () => {
  const { ask } = await asked(await identityGate({ bob: 'person' }));
  await open('#approvals', 'bob');
  await appears('[data-identity]');
  expect(shown('[data-identity]').textContent).toContain('this browser must be a device of your account');
  expect(shown('[data-identity]').textContent).not.toContain('I checked, it is them');
  press(named('Not them'));
  await until(async () => expect((await ask()).code).toBe('gate_denied'));
});

it('says which people could not be reached', async () => {
  const gate = await identityGate({ bob: 'person' });
  const { get } = env.ACCOUNTS;
  env.ACCOUNTS.get = name => name === 'bob' ? { fetch: async () => { throw new Error('unreachable'); } } : get.call(env.ACCOUNTS, name);
  await asked(gate);
  await open('#approvals');
  await until(() => expect(shown('#approval-list').textContent).toContain('Could not be reached: Who knows Alice'));
});

it('shows the one who asks the words to say, and how far it is', async () => {
  const gate = await identityGate({ bob: 'person', carol: 'person' }, { n: 2 });
  const { words } = await asked(gate);
  await (await confirmer('bob')).confirm();
  await open('#approvals');
  await appears('.word-note');
  expect(shown('#approval-list').textContent).toContain(`these four words: ${words}.`);
  expect(shown('#approval-list').textContent).toContain('unless answered. So far 1 confirmed that it is you.');
  expect(shown('#approval-list').textContent).toContain('Who knows Alice (People who confirm it is me)');
});
