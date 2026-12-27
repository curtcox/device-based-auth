// @vitest-environment jsdom
// What the owner reads when a site asks for an approval the credential does not need (^mp-extra-gates), against the real Worker.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { closePage, openPage, shown, until } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';
import { unbase32 } from '../../test-utils/base32.js';
import { gateHelpers } from '../../test-utils/gates.js';

let env;
const DELETE = 'hashbin:content:delete'; const WHY = /the site asks for this approval too, beyond what the credential needs/i;
const { asker } = gateHelpers(() => env);
const worker = async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); };
beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'operator']) await setFunds(env, who, 5_000_000);
  localStorage.setItem('dba-local-user', 'alice');
});
afterEach(closePage);

it('says so on the Approvals page, and not for what the credential needs itself', async () => {
  for (const [grants, extra] of [[{ require: { step_up: true } }, undefined], [{}, [{ kinds: ['owner'] }]]]) await (await asker([{ actions: [DELETE], ...grants }])).ask(DELETE, undefined, undefined, extra);
  openPage({ at: '/app.html#approvals', worker });
  await import('./app.js');
  await until(() => expect(shown('#approval-list').textContent.split(DELETE)).toHaveLength(3));
  expect(shown('#approval-list').textContent.split(WHY)).toHaveLength(2);
});

it('says so on the approval page a link opens', async () => {
  const { ask } = await asker([{ actions: [DELETE] }]);
  const { body: gate } = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'totp', label: 'App' } });
  const { hotp } = await import('../../src/services/totp.js');
  const code = await hotp(unbase32(gate.setup.secret), Math.floor(Date.now() / 30000));
  expect((await call(env, 'POST', `/api/v1/gates/${gate.id}/activate`, { auth: 'alice', body: { code } })).status).toBe(200);
  const { gate_request } = await ask(DELETE, undefined, undefined, [{ kinds: ['totp'] }]);
  openPage({ at: `/gate.html${new URL(gate_request.approve_url).hash}`, worker });
  await import('./gate.js');
  await until(() => expect(shown('#gate-summary').textContent).toMatch(WHY));
});
