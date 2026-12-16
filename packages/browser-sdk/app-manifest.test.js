import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { appManifest, approveAppManifest, manifestBudget } from './app-manifest.js';

const origin = 'https://doorbell.example';
const sample = () => ({ dba_app: 1, name: 'Doorbell log', origins: [origin], purpose: 'Publish each ring and send a notification.',
  grants: [{ aud: 'hashbin.org', actions: ['hashbin:content:write'], budget_usd_per_month: 1 }, { aud: 'subetha.us', actions: ['subetha:publish'], resources: ['@me/doorbell_*'], budget_usd_per_month: 0.5 }], budget_usd_per_month: 1 });

describe('composite app manifests (B11 J5)', () => {
  it('derives one bounded multi-audience credential and keeps the overall soft cap separate', () => {
    const result = appManifest(sample(), origin);
    expect(result).toMatchObject({ aud: ['hashbin.org', 'subetha.us'], app: { name: 'Doorbell log', origin }, budget_microdollars: 1000000 });
    expect(result.grants[1]).toEqual({ actions: ['subetha:publish'], resources: ['@me/doorbell_*'], limits: { spend_usd_per_month: 0.5 } });
  });
  it('requires an exact app origin and refuses misleading metadata or permissions', () => {
    for (const by of [undefined, 'https://other.example', `${origin}/path`, 'javascript:alert(1)']) expect(() => appManifest(sample(), by)).toThrow();
    for (const mutation of [m => { m.origins = [origin, origin]; }, m => { m.name += '\nOther app'; }, m => { m.grants[0].actions = ['hashbin:*']; }, m => { m.grants[0].actions = ['cronly:run']; }, m => { m.grants.push(m.grants[0]); }, m => { m.grants[0].limits = {}; }, m => { m.extra = true; }]) {
      const value = sample(); mutation(value); expect(() => appManifest(value, origin)).toThrow();
    }
  });
  it('accepts only exact safe micro-dollar budgets', () => {
    expect(manifestBudget(0.000001)).toBe(1); expect(manifestBudget(0.3)).toBe(300000); expect(manifestBudget(0)).toBe(0);
    for (const value of ['1', -1, NaN, Infinity, 0.0000001, Number.MAX_SAFE_INTEGER]) expect(() => manifestBudget(value)).toThrow();
  });
  it('allows the owner to lower site and overall caps and add restrictions, never widen them', () => {
    const requested = appManifest(sample(), origin);
    const grants = [{ ...requested.grants[1], limits: { spend_usd_per_month: 0.1 }, resources: ['@me/doorbell_front'] }];
    expect(approveAppManifest(requested, { aud: ['subetha.us'], grants, budget_usd_per_month: 0.05 })).toMatchObject({ budget_microdollars: 50000 });
    for (const change of [{ budget_usd_per_month: 2 }, { aud: ['cronly.org'] }, { grants: [{ actions: ['subetha:publish'], limits: { spend_usd_per_month: 2 } }] }, { grants: [{ actions: ['hashbin:content:write'] }] }]) expect(() => approveAppManifest(requested, change)).toThrow();
  });
});

const { valid, invalid } = JSON.parse(readFileSync(new URL('../../spec/vectors/app-manifest.json', import.meta.url)));
describe('app manifest vectors (spec/app-manifest.md)', () => {
  it.each(valid.map(c => [c.name, c]))('accepts %s', (_, { manifest, requested_by, expected }) => {
    expect(appManifest(manifest, requested_by)).toMatchObject(expected);
  });
  it.each(invalid.map(c => [c.name, c]))('refuses %s', (_, { manifest, requested_by }) => {
    expect(() => appManifest(manifest, requested_by)).toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
  });
});
