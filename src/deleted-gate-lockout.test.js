import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';

// ^deleted-gate-lockout: a gate that sign-in gates name cannot be deleted, since the entries
// naming it could never be approved again; and settings that already name a gate gone before this
// fix can still be changed, and the dead entry dropped. (A circle is different: removing it through
// its announced day is the designed way out of one, and a removed circle no longer gates sign-in.)

let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });
const { phoneGate } = gateHelpers(() => env);
const put = body => call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body });
const signInGates = async () => (await call(env, 'GET', '/api/v1/settings/sign-in-gates', { auth: 'alice' })).body;

describe('a gate that sign-in gates name', () => {
  it('cannot be deleted until it is taken out of them, which it approves itself', async () => {
    const { gate, as } = await phoneGate();
    expect((await put({ audiences: { 'cronly.org': [{ any: [gate], timeout_s: 120 }] } })).status).toBe(200);
    const refused = await call(env, 'DELETE', `/api/v1/gates/${gate}`, { auth: 'alice' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'gate_in_sign_in_gates', lists: ['cronly.org'] });
    expect((await call(env, 'GET', '/api/v1/gates', { auth: 'alice' })).body.items.map(g => g.id)).toContain(gate);
    // Taking it out is a loosening, so the gate approves it; then it can go.
    const out = await put({ audiences: {} });
    expect(out.status).toBe(202);
    await as('POST', `/api/v1/gate-requests/${out.body.gate_request.id}/answer`, { gate, decision: 'allow' });
    expect((await put({ audiences: {} })).status).toBe(200);
    expect((await call(env, 'DELETE', `/api/v1/gates/${gate}`, { auth: 'alice' })).status).toBe(200);
  });

  it('is not held up by a gate deleted before the fix: other changes apply, and its dead entry can be dropped', async () => {
    const dead = await phoneGate('alice', 'Lost phone');
    const live = await phoneGate('alice', 'Tablet');
    expect((await put({ audiences: { 'cronly.org': [{ any: [dead.gate] }], 'hashbin.org': [{ any: [live.gate] }] } })).status).toBe(200);
    // What an account looked like after deleting a named gate before the fix.
    await env.ACCOUNTS.get('alice').storage.delete(`gate:${dead.gate}`);
    // An unrelated change used to fail with unknown_gate for the gate that is gone.
    const tighter = await put({ audiences: { 'cronly.org': [{ any: [dead.gate] }], 'hashbin.org': [{ any: [live.gate] }], 'subetha.us': [{ any: [live.gate] }] } });
    expect(tighter.status, JSON.stringify(tighter.body)).toBe(200);
    // A gate the change adds must still exist.
    expect((await put({ default: [{ any: ['gate_NOSUCHGATE'] }] })).body.code).toBe('unknown_gate');
    // Nothing can approve the dead entry, so dropping it does not wait (it used to be refused for good).
    const dropped = await put({ audiences: { 'hashbin.org': [{ any: [live.gate] }], 'subetha.us': [{ any: [live.gate] }] } });
    expect(dropped.status, JSON.stringify(dropped.body)).toBe(200);
    expect((await signInGates()).audiences['cronly.org']).toBeUndefined();
    // A live gate's entry still waits for that gate.
    expect((await put({ audiences: { 'subetha.us': [{ any: [live.gate] }] } })).status).toBe(202);
  });
});
