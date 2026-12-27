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

it('removes them when gates are no longer required', async () => {
  row().querySelector('.policy-require').checked = false;
  save();
  await until(async () => expect(await kept()).toBeUndefined());
});
