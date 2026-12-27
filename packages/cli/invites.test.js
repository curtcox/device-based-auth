// `dba approvals` for a person asked to confirm who somebody is (^mp-identity-gate), against the Worker.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { approvals } from './commands/gates.js';
import { createClient } from './client.js';
import { describePendingGate } from './gates.js';
import { newDeviceKey } from './device-key.js';
import { usableDevice } from './commands/profile.js';
import { call, fundedEnv, ORIGIN, settle, worker } from '../../test-utils/env.js';
import { gateHelpers } from '../../test-utils/gates.js';
import { identityHelpers } from '../../test-utils/identity.js';

vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: vi.fn() }));
let env; let printed; let profile;
const { asker } = gateHelpers(() => env);
const { identityGate, ready } = identityHelpers(() => env);
beforeEach(async () => {
  printed = ''; vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed += text; return true; });
  env = await fundedEnv('alice', 'bob', 'carol', 'operator');
  profile = { client: createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) }) };
  const key = await newDeviceKey();
  const { credential } = (await call(env, 'POST', '/api/v1/credentials', { auth: 'bob', body: { public_jwk: key.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:approvals:answer'] }] } })).body;
  usableDevice.mockResolvedValue({ key, credential });
});
afterEach(() => { vi.restoreAllMocks(); });

/** Bob is asked about a request of alice's; returns what the site asks with, the words and the invite's id. */
async function asked(gate) {
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }]);
  const { gate_request } = await ask(); await settle(env);
  await approvals(profile, { options: {}, positionals: [] });
  return { ask, gate_request, id: printed.match(/ginv_\w+/)[0] };
}
const run = (options, ...positionals) => approvals(profile, { options, positionals });

it('lists the question with its words, and confirms it with a receipt this device signs', async () => {
  const { ask, gate_request, id } = await asked(await identityGate({ bob: 'person' }));
  expect(printed).toContain('Is it really alice? Someone using that account wants to hashbin:content:delete at hashbin.org, from Test device');
  expect(printed).toContain(`They must say: ${gate_request.words.join(' ')}`);
  expect(describePendingGate(gate_request)).toContain(`say: ${gate_request.words.join(' ')}`);
  await expect(run({}, 'allow', id)).rejects.toThrow(`dba approvals confirm ${id} --method in_person|call_back`);
  await expect(run({}, 'confirm', id)).rejects.toThrow(/--method in_person\|call_back/);
  await expect(run({ method: 'call_back' }, 'confirm', 'ginv_0000000000000000')).rejects.toMatchObject({ code: 'not_found' });
  await run({ method: 'call_back' }, 'confirm', id);
  expect(printed).toContain('Confirmed that it is alice who asks to hashbin:content:delete at hashbin.org. The request is now allowed.');
  expect((await ask()).gates).toMatchObject([{ kind: 'identity', checked: [{ method: 'call_back' }] }]);
});

it('says no with a reason, which only a no has', async () => {
  const { ask, id } = await asked(await identityGate({ bob: 'person' }));
  await expect(run({ reason: 'not_them' }, 'allow', id)).rejects.toThrow(/--reason goes with deny/);
  await expect(run({ reason: 'maybe' }, 'deny', id)).rejects.toThrow(/not_them or wrong/);
  await run({ reason: 'not_them' }, 'deny', id);
  expect(printed).toContain('the request is now denied');
  expect((await ask()).code).toBe('gate_denied');
});

it('asks a member of a circle as before', async () => {
  const { id } = await asked(await ready(['bob', 'carol'], { n: 1, min_wait_s: 0 }));
  expect(printed).toContain('dba alice asks "My chosen people" (1 of 2 must approve; one refusal stops it) to allow hashbin:content:delete at hashbin.org');
  await expect(run({ method: 'call_back' }, 'confirm', id)).rejects.toMatchObject({ code: 'not_found' });
  await run({}, 'allow', id);
  expect(printed).toContain(`Allowed ${id}: the request is now allowed.`);
});
