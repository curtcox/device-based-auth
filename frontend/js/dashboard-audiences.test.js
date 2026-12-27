// @vitest-environment jsdom
// Gate policies on the Audiences page, against the real Worker: saving the form keeps what it cannot edit.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appears, closePage, openPage, press, shown, until } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';

let env;
const DELETE = 'hashbin:content:delete';
const ALL = [{ kinds: ['webauthn'] }, { kinds: ['circle'], approvals: 3, others_only: true }];
const hashbin = async () => (await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body;
const kept = async () => (await hashbin()).catalog.find(e => e.action === DELETE).gates;
beforeEach(async () => {
  env = await testEnv();
  await setFunds(env, 'operator', 5_000_000);
  const { catalog } = await hashbin();
  await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { catalog: catalog.map(e => e.action === DELETE ? { ...e, gates: { all: ALL } } : e) } });
  localStorage.setItem('dba-local-user', 'operator');
  openPage({ at: '/app.html#audiences', worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); } });
  await import('./app.js');
  await appears(`tr[data-key="${DELETE}"]`);
});
afterEach(closePage);

const row = () => shown(`tr[data-key="${DELETE}"]`);
const save = () => press(row().closest('.gate-policies').querySelector('.save-policies'));

it('shows several requirements in words and keeps them when another setting is saved', async () => {
  expect(row().textContent).toContain('a gate of kind webauthn; and separately a gate of kind circle, that needs at least 3 approvals');
  row().querySelector('.policy-strict').checked = true;
  save();
  await until(async () => expect(await kept()).toEqual({ require: true, kinds: [], all: ALL, fail_open: false }));
});

const approvals = tr => [...tr.nextElementSibling.querySelectorAll('.requirement')];
const button = (within, name) => [...within.querySelectorAll('button')].find(b => b.textContent === name && !b.closest('[hidden]') && !b.hidden);

it('changes and removes separate approvals', async () => {
  const [key, circle] = approvals(row());
  expect(circle.querySelector('.req-approvals').value).toBe('3');
  circle.querySelector('.req-wait').value = '90';
  circle.querySelector('.req-others').checked = false;
  press(button(key, 'Remove'));
  save();
  await until(async () => expect(await kept()).toEqual({ require: true, kinds: [], all: [{ kinds: ['circle'], approvals: 3, min_wait_s: 5400 }] }));
});

it('asks for several approvals of an action that asked for none, once each says its kinds', async () => {
  const other = [...document.querySelectorAll('tr[data-key^="hashbin:content:"]')].find(tr => tr !== row() && !tr.querySelector('.policy-require').checked);
  expect(other.nextElementSibling.hidden).toBe(true);
  press(button(other, 'Several approvals'));
  const [first, second] = approvals(other);
  first.querySelector('.req-kinds').value = 'webauthn, totp';
  save();
  await until(() => expect(shown('.gate-policies .notice').textContent).toBe(`Say which kinds of gate count for each approval of ${other.dataset.key}.`));
  second.querySelector('.req-kinds').value = 'circle';
  second.querySelector('.req-people').value = '2';
  save();
  await until(async () => expect((await hashbin()).catalog.find(e => e.action === other.dataset.key).gates).toEqual({ require: true, kinds: [], all: [{ kinds: ['webauthn', 'totp'] }, { kinds: ['circle'], people: 2 }] }));
});

const record = () => row().closest('[data-audience]').querySelector('.site-record-form');
const saveRecord = () => press(record().querySelector('button[type="submit"]'));

it('changes what a site is and keeps the gates its actions ask for', async () => {
  const before = await hashbin();
  record().elements.description.value = 'Content by hash';
  record().elements.catalog.value += '\nhashbin:content:pin Keep content from expiring';
  saveRecord();
  await until(async () => expect((await hashbin()).description).toBe('Content by hash'));
  const after = await hashbin();
  expect(after.catalog).toEqual([...before.catalog, { action: 'hashbin:content:pin', description: 'Keep content from expiring' }]);
  expect(after.redirect_uris).toEqual(before.redirect_uris);
});

it('charges nothing when nothing changed', async () => {
  const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'operator' })).body.balance_microdollars;
  const before = await balance();
  saveRecord();
  await until(() => expect(record().textContent).toContain('Nothing has changed'));
  expect(await balance()).toBe(before);
});

it('removes them when gates are no longer required', async () => {
  row().querySelector('.policy-require').checked = false;
  save();
  await until(async () => expect(await kept()).toBeUndefined());
});
