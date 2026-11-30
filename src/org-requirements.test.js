import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll } from '../test-utils/env.js';
import { createProof, decodeJws } from '../packages/verify/src/index.js';

// STATUS B17 VX7: organisation requirements in grants. Until the membership cache and the vendor
// identity adapters exist, DBA knows no memberships: such grants are accepted but never allow,
// online or offline, and no confirmation claims to have checked them.

let env;
beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});

describe('organisation requirements (VX7)', () => {
  it('issues them and refuses online use without a membership, with the grant beside it unaffected', async () => {
    const device = await newDevice();
    const grants = [{ actions: ['hashbin:content:write'], require: { github: { org_id: '9919' } } }, { actions: ['hashbin:content:delete'] }];
    const { approve } = await enroll(env, 'alice', device, { grants });
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    const credential = approve.body.credential;
    expect(decodeJws(credential).payload.grants[0].require.github).toEqual({ org_id: '9919' });
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
    const url = 'https://hashbin.org/api/content';
    const ask = async action => call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action } });
    const denied = (await ask('hashbin:content:write')).body;
    expect(denied.allow).toBe(false);
    expect(denied.per_grant_reasons[0]).toEqual(['org_membership_required']);
    expect((await ask('hashbin:content:delete')).body.allow).toBe(true);
  });

  it('refuses malformed requirements at issuance', async () => {
    const { start } = await enroll(env, 'alice', await newDevice(), { grants: [{ actions: ['hashbin:content:write'], require: { github: { org_id: 9919 } } }] }).catch(e => ({ start: { error: e.message } }));
    expect(JSON.stringify(start)).toMatch(/org_id must be the numeric organisation id/);
  });
});
