import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';

// STATUS B20 FK1 (todo/fragment_kit_slice_c.md): the device credential that asked reads and
// withdraws its own gate request, as frame 1.4's gate_status and cancel_gate do.

let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });
const { audit, phoneGate, asker } = gateHelpers(() => env);

const grants = gate => [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 3600 }] } }];
const own = (device, credential) => async (method, path) => call(env, method, path, { headers: await device.headers(method, path, credential) });

describe('a gate request read and withdrawn by the credential that asked', () => {
  it('reads its own request without dba:approvals:answer, as it moves from pending to allowed', async () => {
    const { gate, as } = await phoneGate();
    const { ask, device, credential } = await asker(grants(gate));
    const { id } = (await ask()).gate_request;
    const mine = own(device, credential);
    expect((await mine('GET', `/api/v1/gate-requests/${id}`)).body).toMatchObject({ id, status: 'pending', entries: [{ outcome: null, deadline: expect.any(Number) }] });
    // It cannot list or answer requests: those stay with the owner and approving devices.
    expect((await mine('GET', '/api/v1/gate-requests')).body.code).toBe('insufficient_scope');
    expect((await mine('POST', `/api/v1/gate-requests/${id}/answer`)).body.code).toBe('insufficient_scope');
    await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'allow' });
    expect((await mine('GET', `/api/v1/gate-requests/${id}`)).body.status).toBe('allowed');
    expect((await ask()).allow).toBe(true);
  });

  it("does not show another credential's request", async () => {
    const { gate } = await phoneGate();
    const first = await asker(grants(gate));
    const other = await asker(grants(gate));
    const { id } = (await first.ask()).gate_request;
    expect((await own(other.device, other.credential)('GET', `/api/v1/gate-requests/${id}`)).status).toBe(404);
    expect((await own(other.device, other.credential)('POST', `/api/v1/gate-requests/${id}/cancel`)).status).toBe(404);
  });

  it('withdraws a pending request; asking again opens a new one', async () => {
    const { gate, as } = await phoneGate();
    const { ask, device, credential } = await asker(grants(gate));
    const { id } = (await ask()).gate_request;
    const mine = own(device, credential);
    expect((await mine('POST', `/api/v1/gate-requests/${id}/cancel`)).body).toMatchObject({ id, status: 'withdrawn' });
    expect((await mine('GET', `/api/v1/gate-requests/${id}`)).status).toBe(404);
    expect((await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'allow' })).status).toBe(404);
    const again = await ask();
    expect(again.code).toBe('gate_pending');
    expect(again.gate_request.id).not.toBe(id);
    expect(await audit('alice')).toContain('gate.withdrawn');
  });

  it('does not withdraw a settled request, and the owner session cannot withdraw for the device', async () => {
    const { gate, as } = await phoneGate();
    const { ask, device, credential } = await asker(grants(gate));
    const { id } = (await ask()).gate_request;
    expect((await call(env, 'POST', `/api/v1/gate-requests/${id}/cancel`, { auth: 'alice' })).body.code).toBe('insufficient_scope');
    await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'deny' });
    expect((await own(device, credential)('POST', `/api/v1/gate-requests/${id}/cancel`)).body.code).toBe('request_settled');
  });
});
