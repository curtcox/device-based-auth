import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, setFunds } from '../../test-utils/env.js';

// A refused API key says what to fix (^invalid-auth-help), without saying which keys exist.
describe('a refused API key', () => {
  let env; let key;
  beforeEach(async () => { env = await testEnv(); await setFunds(env, 'owner', 1000000); key = (await call(env, 'POST', '/api/v1/keys', { auth: 'owner', body: { name: 'k', scopes: ['credentials:read'] } })).body.secret; });
  const ask = auth => call(env, 'GET', '/api/v1/credentials', { auth });

  it('is told apart by what is wrong with it', async () => {
    expect((await ask(`ApiKey ${key}`)).status).toBe(200);
    const cases = [
      [`Bearer ${key}`, 'wrong_scheme', 'Authorization: ApiKey'],
      [`DBA ${key}`, 'wrong_scheme', 'Authorization: ApiKey'],
      ['ApiKey hbk_something', 'malformed', 'starts with dbak_'],
      [`ApiKey ${key.slice(0, -10)}`, 'altered', `(${key.length - 10} characters arrived)`],
      [`ApiKey ${key.slice(0, -2)}`, 'altered', `(${key.length - 2} characters arrived)`]
    ];
    for (const [auth, reason, text] of cases) {
      const { status, body } = await ask(auth);
      expect([status, body.code, body.reason], auth.slice(0, 12)).toEqual([401, 'invalid_auth', reason]);
      expect(body.error).toContain(text);
      expect(JSON.stringify(body)).not.toContain(key.slice(5, 40));
    }
  });

  it('says a revoked key is no longer accepted', async () => {
    const { items } = (await call(env, 'GET', '/api/v1/keys', { auth: 'owner' })).body;
    expect((await call(env, 'DELETE', `/api/v1/keys/${items[0].id}`, { auth: 'owner' })).status).toBe(200);
    const { status, body } = await ask(`ApiKey ${key}`);
    expect([status, body.code, body.reason]).toEqual([401, 'invalid_auth', 'not_accepted']);
  });
});
