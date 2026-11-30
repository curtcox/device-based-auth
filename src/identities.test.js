import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { identityAccount } from './services/identities.js';

// STATUS B17 VX7: linked vendor identities, one account per identity, listed for siblings
// (dba:identity:read) and in the joined view; unlinking frees the identity for another account.

let env;
beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
const link = (body, auth = 'alice') => call(env, 'POST', '/api/v1/dev/identities', { auth, body });
const GH = { provider: 'github', subject: '583231', display: { login: 'octocat' } };

describe('linked identities (VX7)', () => {
  it('links by immutable id, refreshes the display, and keeps one account per identity', async () => {
    const first = await link(GH);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ provider: 'github', instance: 'github.com', subject: '583231', display: { login: 'octocat' }, created: true });
    expect(first.body.id).toMatch(/^idl_/);
    const renamed = await link({ ...GH, display: { login: 'octo-cat' } });
    expect(renamed.body).toMatchObject({ id: first.body.id, created: false, display: { login: 'octo-cat' } });
    expect((await link(GH, 'bob')).body.code).toBe('identity_linked_elsewhere');
    expect(await identityAccount(env, GH)).toBe('alice');
    // Another GitHub instance (GHES) is another identity.
    expect((await link({ ...GH, instance: 'ghe.example.com' }, 'bob')).status).toBe(200);
    const listed = (await call(env, 'GET', '/api/v1/identities', { auth: 'alice' })).body.items;
    expect(listed.map(i => i.display.login)).toEqual(['octo-cat']);
  });

  it('validates what an adapter reports', async () => {
    for (const bad of [{ ...GH, provider: 'gitlab' }, { ...GH, subject: 'octocat' }, { ...GH, display: { login: 'a b' } }, { provider: 'microsoft', instance: 'contoso', subject: '11111111-2222-3333-4444-555555555555' }, { provider: 'google', subject: '1', instance: 'evil.example' }]) {
      expect((await link(bad)).body.code, JSON.stringify(bad)).toBe('invalid_identity');
    }
    expect((await link({ provider: 'microsoft', instance: '11111111-2222-3333-4444-555555555555', subject: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', display: { upn: 'ann@contoso.com' } })).status).toBe(200);
  });

  it('unlinks with a security notice and frees the identity', async () => {
    const { id } = (await link(GH)).body;
    const gone = await call(env, 'DELETE', `/api/v1/identities/${id}`, { auth: 'alice' });
    expect(gone.body).toMatchObject({ id, unlinked: true });
    expect(gone.body.key).toBeUndefined();
    expect((await call(env, 'GET', '/api/v1/identities', { auth: 'alice' })).body.items).toEqual([]);
    expect(await identityAccount(env, GH)).toBeNull();
    expect((await link(GH, 'bob')).body.created).toBe(true);
    const audit = JSON.stringify((await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body);
    expect(audit).toContain('identity.unlinked');
  });

  it('is readable with identity:read only, and shown in the joined view', async () => {
    await link(GH);
    const { secret } = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'sibling', scopes: ['identity:read'] } })).body;
    expect((await call(env, 'GET', '/api/v1/identities', { auth: `ApiKey ${secret}` })).body.items[0].subject).toBe('583231');
    expect((await call(env, 'DELETE', '/api/v1/identities/idl_0000000000000000', { auth: `ApiKey ${secret}` })).status).toBe(403);
    const joined = await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    expect(joined.body.identities.map(i => i.subject)).toEqual(['583231']);
  });

  it('is local only', async () => {
    env.ENVIRONMENT = 'production';
    expect([401, 404]).toContain((await link(GH)).status);
  });
});
