// A site that requires several separate gate entries for an action (^mp-policy-all, spec/evaluation.md §3.8).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, newDevice, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { circleHelpers } from '../test-utils/circles.js';
import { DAY } from './utils/time.js';

let env, t;
const realNow = Date.now;
const DELETE = 'hashbin:content:delete';
const { asker, phoneGate } = gateHelpers(() => env);
const { ready, propose, vote } = circleHelpers(() => env);
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 5000000 } });
});
afterEach(() => { Date.now = realNow; });

const site = async () => (await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body;
async function send(gates) {
  const { catalog } = await site();
  const changed = await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { catalog: catalog.map(e => e.action === DELETE ? { ...e, gates } : e) } });
  t += 61000; // Online decisions cache audience records for a minute.
  return changed;
}
async function require(...all) { const changed = await send({ all }); expect(changed.status, JSON.stringify(changed.body)).toBe(200); }
const grant = (...gates) => [{ actions: [DELETE], ...(gates.length ? { require: { gates: gates.map(id => ({ any: [id] })) } } : {}) }];
const PHONE = { kinds: ['dba-device'] };
const HELPERS = { kinds: ['circle'], approvals: 2, others_only: true };

describe('the policy a site sends', () => {
  it('is kept with what an older verifier needs to refuse it', async () => {
    expect((await send({ all: [PHONE, HELPERS], fail_open: false })).status).toBe(200);
    expect((await site()).catalog.find(e => e.action === DELETE).gates).toEqual({ require: true, kinds: [], all: [PHONE, HELPERS], fail_open: false });
    // What was read can be sent back.
    expect((await send({ require: true, kinds: [], all: [PHONE] })).status).toBe(200);
  });

  it('may be the one the docs show', async () => {
    const page = readFileSync(new URL('../frontend/docs/gates.html', import.meta.url), 'utf8');
    const { gates } = JSON.parse(/id="site-policy"[^]*?<pre><code>([^]*?)<\/code>/.exec(page)[1]);
    expect(gates.all).toHaveLength(2);
    expect((await send(gates)).status).toBe(200);
  });

  it.each([
    ['no requirement', { all: [] }, 'must list 1–3'], ['four', { all: [PHONE, PHONE, PHONE, PHONE] }, 'must list 1–3'],
    ['kinds beside all', { all: [PHONE], require: true, kinds: ['totp'] }, 'replaces kinds'], ['require: false', { all: [PHONE], require: false }, 'always requires gates'],
    ['no kinds', { all: [{ approvals: 2 }] }, 'all[0].kinds'], ['an unknown kind', { all: [{ kinds: ['sms'] }] }, 'all[0].kinds'],
    ['an unknown member', { all: [PHONE, { ...PHONE, place: 'office' }] }, 'all[1].place'], ['a requirement that is not an object', { all: ['circle'] }, 'must be an object'],
    ['too many approvals', { all: [{ kinds: ['circle'], approvals: 6 }] }, '1–5'], ['a wait over a day', { all: [{ kinds: ['circle'], min_wait_s: 86401 }] }, '0–86400'],
    ['approvals no gate of the kind counts', { all: [{ kinds: ['webauthn'], approvals: 2 }] }, 'needs circle, group or identity'], ['people without a circle', { all: [{ kinds: ['group'], people: 1 }] }, 'needs circle'],
    ['others only, with a gate that may be the owner\'s', { all: [{ kinds: ['circle', 'webauthn'], others_only: true }] }, 'others_only'], ['an empty list of kinds alone', { require: true, kinds: [] }, 'different gate kinds']
  ])('refuses %s', async (_name, gates, message) => {
    const refused = await send(gates);
    expect(refused).toMatchObject({ status: 400, body: { code: 'invalid_catalog' } });
    expect(refused.body.error).toContain(message);
  });
});

describe('a credential for the action', () => {
  const issue = async grants => call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: (await newDevice()).publicJwk, aud: ['hashbin.org'], grants } });

  it('is issued only with a separate entry for each requirement, and is told the first that is missing', async () => {
    await require(PHONE, HELPERS);
    const { gate } = await phoneGate(); const circle = await ready();
    expect((await issue(grant())).body).toMatchObject({ code: 'gate_required', policy: { all: [PHONE, HELPERS] } });
    const refused = (await issue(grant(gate))).body;
    expect(refused).toMatchObject({ code: 'gate_required', action: DELETE, requirement: 1 });
    expect(refused.error).toContain('a separate require.gates entry whose gates are each a gate of kind circle, that needs at least 2 approvals, not counting the account owner’s own vote');
    expect((await issue(grant(circle, gate))).status).toBe(200);
  });

  it('works once each entry approved', async () => {
    const { gate, as } = await phoneGate(); const circle = await ready(undefined, { min_wait_s: 0 });
    const { ask } = await asker(grant(gate, circle));
    await require(PHONE, HELPERS);
    const waiting = await ask(); expect(waiting.code).toBe('gate_pending'); await settle(env);
    await vote('bob'); await vote('carol');
    expect((await ask()).code).toBe('gate_pending');
    expect((await as('POST', `/api/v1/gate-requests/${waiting.gate_request.id}/answer`, { gate, decision: 'allow' })).status).toBe(200);
    expect(await ask()).toMatchObject({ allow: true });
  });

  it('issued before the policy is refused, with the requirement it lacks', async () => {
    const { gate } = await phoneGate();
    const { ask } = await asker(grant(gate));
    await require(HELPERS, PHONE);
    expect(await ask()).toMatchObject({ allow: false, code: 'forbidden', reasons: ['gate_required'], gate_requirement: 0 });
    await require(PHONE, HELPERS);
    expect(await ask()).toMatchObject({ allow: false, reasons: ['gate_required'], gate_requirement: 1 });
  });

  it('stops meeting the policy when its circle is weakened, from the moment that takes effect', async () => {
    const circle = await ready();
    const { ask } = await asker(grant(circle));
    await require(HELPERS);
    expect((await propose(circle, { n: 1 })).status).toBe(200); await settle(env);
    expect((await ask()).code).toBe('gate_pending');
    t += DAY + 61000;
    expect(await ask()).toMatchObject({ allow: false, reasons: ['gate_required'], gate_requirement: 0 });
  });

  it('meets others_only only with a circle whose owner does not vote', async () => {
    const circle = await ready(undefined, { owner_votes: true });
    const { ask } = await asker(grant(circle));
    await require({ kinds: ['circle'], approvals: 2 });
    expect((await ask()).code).toBe('gate_pending');
    await require(HELPERS);
    expect(await ask()).toMatchObject({ reasons: ['gate_required'], gate_requirement: 0 });
  });
});
