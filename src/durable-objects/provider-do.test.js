import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, runAlarms } from '../../test-utils/env.js';
import { rpc } from '../utils/rpc.js';
import { MAX_ETAG_ENTRIES } from './provider-do.js';
import { providerDoName } from '../providers/platform/provider-ids.js';

describe('ProviderDO (task B17 VX3)', () => {
  let env;
  const doId = providerDoName('github', 'github.com', '1001');

  beforeEach(async () => { env = await testEnv(); });

  it('stores installation state, updates repositories by id, and manages suspension/revocation', async () => {
    const saved = await rpc(env.PROVIDERS_DO, doId, 'save-install', {
      provider: 'github', instance: 'github.com', id: '1001',
      target: { id: '5001', login: 'acme', type: 'Organization' }, account_kind: 'org',
      permissions: { metadata: 'read', contents: 'write' },
      repositories: [{ id: '10', full_name: 'acme/site', private: false, owner_id: '5001' }],
      account: 'alice'
    });
    expect(saved).toMatchObject({ id: '1001', accounts: ['alice'], suspended: false });

    const updated = await rpc(env.PROVIDERS_DO, doId, 'update-repos', {
      added: [{ id: '20', full_name: 'acme/docs', private: true, owner_id: '5001' }],
      removed: [{ id: '10' }]
    });
    expect(updated.count).toBe(1);
    const read = await rpc(env.PROVIDERS_DO, doId, 'get-install');
    expect(Object.keys(read.install.repositories)).toEqual(['20']);

    const susp = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action: 'suspend' });
    expect(susp.install.suspended).toBe(true);
    expect(susp.accounts).toEqual(['alice']);

    const unsusp = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action: 'unsuspend' });
    expect(unsusp.install.suspended).toBe(false);

    const del = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action: 'deleted' });
    expect(del.install.revoked_at).toBeTypeOf('number');
    expect(del.install.suspended).toBe(true);
  });

  it('seals user tokens per account (AAD-isolated) and tracks handed-out tokens with alarm pruning', async () => {
    const now = Date.now();
    await rpc(env.PROVIDERS_DO, doId, 'put-user-token', {
      provider: 'github', instance: 'github.com', id: '1001', account: 'alice',
      token: { access_token: 'ghu_secret', refresh_token: 'ghr_secret', expires_at: now + 3600_000 }
    });
    // Raw storage never stores plaintext tokens.
    const obj = env.PROVIDERS_DO.objects.get(doId);
    const raw = JSON.stringify(await obj.storage.get('utok:alice'));
    expect(raw).not.toContain('ghu_secret');
    expect(raw).not.toContain('ghr_secret');

    const unsealed = await rpc(env.PROVIDERS_DO, doId, 'get-user-token', {
      provider: 'github', instance: 'github.com', id: '1001', account: 'alice'
    });
    expect(unsealed.token).toMatchObject({ access_token: 'ghu_secret', refresh_token: 'ghr_secret' });

    // Handed-out tokens can be popped by cid for early revocation, and expired ones prune on alarm.
    await rpc(env.PROVIDERS_DO, doId, 'record-handed-token', {
      provider: 'github', instance: 'github.com', id: '1001', cid: 'crd_A', account: 'alice',
      token: 'ghs_tok_a', expires_at: now + 3600_000
    });
    await rpc(env.PROVIDERS_DO, doId, 'record-handed-token', {
      provider: 'github', instance: 'github.com', id: '1001', cid: 'crd_EXPIRED', account: 'alice',
      token: 'ghs_tok_old', expires_at: now - 1000
    });

    const popped = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', {
      provider: 'github', instance: 'github.com', id: '1001', cid: 'crd_A'
    });
    expect(popped.tokens).toHaveLength(1);
    expect(popped.tokens[0].token).toBe('ghs_tok_a');

    // Second pop returns empty; alarm cleans up expired rows.
    expect((await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', { provider: 'github', instance: 'github.com', id: '1001' })).tokens).toEqual([]);
    await runAlarms(env);
    expect((await obj.storage.list({ prefix: 'htok:' })).size).toBe(0);
  });

  it('tracks throttle windows and bounds the ETag cache', async () => {
    const now = Date.now();
    await rpc(env.PROVIDERS_DO, doId, 'save-install', { provider: 'github', instance: 'github.com', id: '1001', account: 'alice' });
    await rpc(env.PROVIDERS_DO, doId, 'throttle-set', { until: now + 60_000, reason: 'retry_after' });
    expect((await rpc(env.PROVIDERS_DO, doId, 'get-install', {}, now)).throttle).toMatchObject({ reason: 'retry_after' });

    for (let i = 0; i < MAX_ETAG_ENTRIES + 5; i++) {
      await rpc(env.PROVIDERS_DO, doId, 'etag-put', { key: `k${i}`, etag: `"e${i}"`, status: 200, content_type: 'application/json', body: `{"i":${i}}` }, now + i);
    }
    const obj = env.PROVIDERS_DO.objects.get(doId);
    expect((await obj.storage.list({ prefix: 'etag:' })).size).toBe(MAX_ETAG_ENTRIES);
    expect((await rpc(env.PROVIDERS_DO, doId, 'etag-get', { key: 'k0' }, now + 100)).hit).toBeNull();
    expect((await rpc(env.PROVIDERS_DO, doId, 'etag-get', { key: `k${MAX_ETAG_ENTRIES + 4}` }, now + 100)).hit).toMatchObject({ etag: `"e${MAX_ETAG_ENTRIES + 4}"` });
  });
});
