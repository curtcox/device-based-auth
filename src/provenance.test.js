import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, meter } from '../test-utils/env.js';
import { verifyProvenance } from '../packages/verify/src/provenance.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';

// POST /api/v1/provenance (STATUS B17 VX12, spec/provenance.md): a statement signed for the
// publisher's own content, always asserted_by publisher, verified with DBA's JWKS.

const SHA = 'b5bb9d8014a0f9b1d61e21e796d78dccdf1352f23cd32812f4850b878ae4944c';
const commit = { kind: 'github.commit', repository: 'alice/site', repository_id: '123456', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3' };
let env; let key;
const sign = (body, secret = key) => call(env, 'POST', '/api/v1/provenance', { auth: `ApiKey ${secret}`, body });

beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'publisher', scopes: ['provenance:sign'] } })).body.secret;
});

describe('provenance statements', () => {
  it('signs a statement that verifies with the issuer\'s keys, at its price and cost', async () => {
    const m = meter(env); m.reset();
    const res = await sign({ site: 'hashbin.org', content: { sha256: SHA, media_type: 'text/html' }, source: commit });
    expect(res.status).toBe(200);
    const counts = m.read();
    expect(counts.doRequests).toBeLessThanOrEqual(OPERATIONS.provenance_sign.doRequests);
    expect(counts.rowWrites).toBeLessThanOrEqual(OPERATIONS.provenance_sign.rowWrites);
    expect(res.body.cost_microdollars).toBe(price('provenance_sign'));
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    const { payload } = await verifyProvenance(res.body.statement, { jwks, issuer: res.body.payload.iss, audience: 'hashbin.org', sha256: SHA });
    expect(payload).toMatchObject({ aud: 'hashbin.org', source: { ...commit, asserted_by: 'publisher' }, content: { sha256: SHA } });
    expect(payload.sub).toBe(res.body.payload.sub);
    expect(payload.jti).toMatch(/^prv_[0-9A-Z]{16}$/);
  });

  it('refuses what it cannot sign, before charging', async () => {
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect((await sign({ site: 'not a site', content: { sha256: SHA }, source: commit })).body.code).toBe('invalid_site');
    expect((await sign({ site: 'hashbin.org', content: { sha256: SHA }, source: { ...commit, asserted_by: 'proxy' } })).body.code).toBe('invalid_provenance');
    const bad = await sign({ site: 'hashbin.org', content: { sha256: 'abc' }, source: { kind: 'dropbox.file' } });
    expect(bad.status).toBe(400);
    expect(bad.body.problems.length).toBeGreaterThanOrEqual(2);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
  });

  it('needs the provenance:sign scope', async () => {
    const other = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'reader', scopes: ['account:read'] } })).body.secret;
    expect((await sign({ site: 'hashbin.org', content: { sha256: SHA }, source: commit }, other)).status).toBe(403);
  });
});
