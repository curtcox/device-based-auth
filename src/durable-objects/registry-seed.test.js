import { describe, it, expect } from 'vitest';
import { RegistryDO } from './registry-do.js';
import { MemoryStorage } from '../../test-utils/storage.js';
import { FIRST_PARTY, LEDGER_AUDIENCE, PROVIDER_AUDIENCES } from '../services/first-party.js';

const make = storage => new RegistryDO({ storage }, { OPERATOR_ACCOUNT: 'acct_operator' });
const ask = async (registry, args) => (await registry.fetch(new Request('http://registry/', { method: 'POST', body: JSON.stringify(args) }))).json();

describe('first-party audience seeding', () => {
  it('upgrades the existing tally audience to an opt-in summary without granting admin service access', async () => {
    const storage = new MemoryStorage();
    const old = { ...LEDGER_AUDIENCE, owner: 'acct_operator', first_party: true,
      catalog: LEDGER_AUDIENCE.catalog.map(({ service: _service, ...entry }) => entry) };
    delete old.summary_url;
    await storage.put('aud:tally.devicebasedauth.org', old);
    await storage.put('ns:tally', 'tally.devicebasedauth.org');
    await storage.put('seeded:v19', true);
    const current = await ask(make(storage), { op: 'get', name: 'tally.devicebasedauth.org' });
    expect(current.summary_url).toBe('https://tally.devicebasedauth.org/v1/dba/summary');
    expect(current.catalog.filter(entry => entry.service).map(entry => entry.action)).toEqual(['tally:account:read']);
    expect(current.catalog.find(entry => entry.action === 'tally:admin').service).toBeUndefined();
  });

  it('seeds every first-party and provider audience, owned by the operator', async () => {
    const registry = make(new MemoryStorage());
    for (const { name, namespace } of [...FIRST_PARTY, LEDGER_AUDIENCE, ...PROVIDER_AUDIENCES]) {
      const audience = await ask(registry, { op: 'get', name });
      expect(audience).toMatchObject({ name, namespace, owner: 'acct_operator', first_party: true });
    }
    expect(FIRST_PARTY.map(a => a.name)).toContain('subetha.us');
    expect(PROVIDER_AUDIENCES.map(a => a.name)).toEqual(['github.com', 'graph.microsoft.com', 'googleapis.com']);
  });

  it('adds an audience that joined FIRST_PARTY to a registry seeded before it, keeping what is there', async () => {
    const storage = new MemoryStorage();
    // A registry seeded at v1 (before subetha.us), whose cronly entry its owner has since changed.
    for (const audience of FIRST_PARTY.filter(a => a.name !== 'subetha.us')) {
      await storage.put(`aud:${audience.name}`, { ...audience, owner: 'acct_operator', first_party: true, ...(audience.name === 'cronly.org' ? { revocation_webhook: 'https://cronly.org/hooks/dba' } : {}) });
      await storage.put(`ns:${audience.namespace}`, audience.name);
    }
    await storage.put('seeded:v1', true);
    const registry = make(storage);
    expect(await ask(registry, { op: 'get', name: 'subetha.us' })).toMatchObject({ namespace: 'subetha', first_party: true, owner: 'acct_operator' });
    expect((await ask(registry, { op: 'get', name: 'cronly.org' })).revocation_webhook).toBe('https://cronly.org/hooks/dba');
  });

  it('never overwrites a customer audience that took a first-party name or namespace first', async () => {
    const storage = new MemoryStorage();
    await storage.put('aud:subetha.example', { name: 'subetha.example', namespace: 'subetha', owner: 'acct_customer' });
    await storage.put('ns:subetha', 'subetha.example');
    await storage.put('seeded:v1', true);
    const registry = make(storage);
    expect((await ask(registry, { op: 'get', name: 'subetha.us' })).code).toBe('unknown_audience');
    expect(await ask(registry, { op: 'get', name: 'subetha.example' })).toMatchObject({ owner: 'acct_customer' });
  });

  it('upgrades an existing catalog once, preserving gate policies, disabled webhooks and redirects', async () => {
    const storage = new MemoryStorage();
    const audience = FIRST_PARTY.find(a => a.name === 'devicebasedauth.org');
    const current = { ...audience, catalog: audience.catalog.filter(entry => !entry.action.startsWith('dba:networks:')).map(entry => ({ ...entry, gates: { require: true, fail_open: false } })), owner: 'acct_operator', first_party: true, revocation_webhook: null, redirect_uris: ['https://devicebasedauth.org/custom'], sign_in_gates: { require: true } };
    await storage.put('aud:devicebasedauth.org', current);
    await storage.put('ns:dba', 'devicebasedauth.org');
    await storage.put('seeded:v2', true);
    const registry = make(storage);
    const upgraded = await ask(registry, { op: 'get', name: audience.name });
    expect(upgraded).toEqual({ ...current, catalog: [...current.catalog, ...audience.catalog.filter(entry => entry.action.startsWith('dba:networks:'))] });
    // An operator can remove an action after the migration; reads and restarts do not restore it.
    await ask(registry, { op: 'update', name: audience.name, owner: 'acct_operator', changes: { catalog: current.catalog } });
    expect((await ask(make(storage), { op: 'get', name: audience.name })).catalog).toEqual(current.catalog);
  });

  it('adds subetha:notify, subetha:topics:setup, subetha:routing:*, subetha:tokens:write, subetha:reports:setup and subetha:account:link to a subetha.us catalog seeded at v3, keeping its gate policies and settings (task S16)', async () => {
    const storage = new MemoryStorage();
    const audience = FIRST_PARTY.find(a => a.name === 'subetha.us');
    expect(audience.catalog.map(entry => entry.action)).toEqual(['subetha:session', 'subetha:account:read', 'subetha:account:link', 'subetha:publish', 'subetha:subscribe', 'subetha:notify', 'subetha:topics:setup', 'subetha:routing:read', 'subetha:routing:write', 'subetha:tokens:write', 'subetha:reports:setup', 'subetha:workspaces:setup', 'subetha:workspaces:channels:write']);
    expect(audience.catalog.find(entry => entry.action === 'subetha:tokens:write').gates).toEqual({ require: true, fail_open: false });
    expect(audience.catalog.find(entry => entry.action === 'subetha:account:link').gates).toEqual({ require: true, fail_open: false });
    expect(audience.catalog.find(entry => entry.action === 'subetha:workspaces:setup').gates).toEqual({ require: true, fail_open: false });
    expect(audience.catalog.find(entry => entry.action === 'subetha:workspaces:channels:write').gates).toBeUndefined();
    const added = ['subetha:account:link', 'subetha:notify', 'subetha:topics:setup', 'subetha:routing:read', 'subetha:routing:write', 'subetha:tokens:write', 'subetha:reports:setup', 'subetha:workspaces:setup', 'subetha:workspaces:channels:write'];
    const current = { ...audience, catalog: audience.catalog.filter(entry => !added.includes(entry.action)).map(entry => entry.action === 'subetha:publish' ? { ...entry, gates: { require: true, fail_open: false } } : entry), owner: 'acct_operator', first_party: true, revocation_webhook: 'https://subetha.us/hooks/dba', redirect_uris: ['https://subetha.us/auth/dba/callback'] };
    await storage.put('aud:subetha.us', current);
    await storage.put('ns:subetha', 'subetha.us');
    await storage.put('seeded:v3', true);
    const upgraded = await ask(make(storage), { op: 'get', name: 'subetha.us' });
    expect(upgraded).toEqual({ ...current, catalog: [...current.catalog, ...audience.catalog.filter(entry => added.includes(entry.action))] });
  });

  it('seeds hashbin:account as a gated, fail-closed action', async () => {
    const hashbin = FIRST_PARTY.find(a => a.name === 'hashbin.org');
    expect(hashbin.catalog.find(entry => entry.action === 'hashbin:account')).toMatchObject({
      action: 'hashbin:account', gates: { require: true, fail_open: false }
    });
  });

  it('migrates v4 summary URLs and service flags without losing operator policies (B11)', async () => {
    const storage = new MemoryStorage();
    for (const audience of FIRST_PARTY) {
      const { summary_url: _url, ...old } = audience;
      const current = { ...old, owner: 'acct_operator', first_party: true,
        catalog: old.catalog.filter(e => !['dba:joined:read', 'cronly:account:read', 'subetha:account:read'].includes(e.action))
          .map(({ service: _service, ...entry }) => ({ ...entry, gates: { require: true } })) };
      await storage.put(`aud:${audience.name}`, current);
      await storage.put(`ns:${audience.namespace}`, audience.name);
    }
    await storage.put('seeded:v4', true);
    const registry = make(storage);
    for (const expected of FIRST_PARTY) {
      const actual = await ask(registry, { op: 'get', name: expected.name });
      expect(actual.summary_url).toBe(expected.summary_url);
      for (const entry of expected.catalog) {
        // Every entry here had operator gates, which seeding keeps: compare the rest.
        const { gates: _gates, ...shape } = entry;
        expect(actual.catalog).toContainEqual(expect.objectContaining(shape));
        if (entry.action === 'hashbin:balance:read') expect(actual.catalog.find(e => e.action === entry.action).gates).toEqual({ require: true });
      }
    }
  });

  it.each([
    { first_party: false, owner: 'acct_operator', namespace: 'dba', namespaceOwner: 'devicebasedauth.org' },
    { first_party: true, owner: 'acct_customer', namespace: 'dba', namespaceOwner: 'devicebasedauth.org' },
    { first_party: true, owner: 'acct_operator', namespace: 'custom', namespaceOwner: 'devicebasedauth.org' },
    { first_party: true, owner: 'acct_operator', namespace: 'dba', namespaceOwner: 'other.example' }
  ])('does not upgrade a conflicting or transferred catalog: %j', async ({ namespaceOwner, ...fields }) => {
    const storage = new MemoryStorage();
    const current = { name: 'devicebasedauth.org', catalog: [], ...fields };
    await storage.put('aud:devicebasedauth.org', current);
    await storage.put('ns:dba', namespaceOwner);
    await storage.put('seeded:v2', true);
    expect(await ask(make(storage), { op: 'get', name: current.name })).toEqual(current);
  });
});

describe('seed version', () => {
  it('is bumped whenever a first-party action is added (production keeps the old catalog otherwise)', async () => {
    const { FIRST_PARTY, LEDGER_AUDIENCE, PROVIDER_AUDIENCES } = await import('../services/first-party.js');
    const { SEEDED_ACTIONS_DIGEST } = await import('./registry-do.js');
    const actions = [...FIRST_PARTY, LEDGER_AUDIENCE, ...PROVIDER_AUDIENCES].flatMap(s => s.catalog.map(c => c.action)).sort().join('\n');
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(actions)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
    expect(digest, 'FIRST_PARTY/PROVIDER_AUDIENCES actions changed: bump SEED_VERSION in registry-do.js and set SEEDED_ACTIONS_DIGEST to this digest; docs examples that show a catalog need re-recording too (npm run test:examples -- --write, and node scripts/dev-joined.mjs --check --write-examples)').toBe(SEEDED_ACTIONS_DIGEST);
  });
});
