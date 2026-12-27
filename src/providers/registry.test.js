import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { PROVIDERS, FLAGS, flagEnabled, parseResource, actionFor, providerError, providerStatus } from './registry.js';

describe('provider registry (VX1)', () => {
  it('has the five vendors, each a complete descriptor', () => {
    expect(Object.keys(PROVIDERS)).toEqual(['github', 'anthropic', 'openai', 'microsoft', 'google']);
    for (const p of Object.values(PROVIDERS)) {
      expect(p.instance.values).toContain(p.instance.default);
      expect(Array.isArray(p.models) && Array.isArray(p.links) && Array.isArray(p.flags)).toBe(true);
      for (const [action, entry] of Object.entries(p.audience?.actions ?? {})) {
        expect(action).toMatch(/^[a-z]+:[a-z]+$/);
        for (const kind of entry.resources) expect(p.audience.resources[kind], `${p.id} ${action} ${kind}`).toBeTruthy();
      }
    }
  });
  it('flag ids are unique', () => { expect(new Set(FLAGS.map(f => f.id)).size).toBe(FLAGS.length); });
  it('every flag is read somewhere: one that nothing reads tells the public catalog of a switch that does nothing', () => {
    const code = execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.js') && !f.endsWith('.test.js'))
      .map(f => readFileSync(f, 'utf8')).join('\n');
    expect(FLAGS.map(f => f.id).filter(id => !new RegExp(`(?<!\\bid: )'${id}'`).test(code))).toEqual([]);
  });
  it('flags take defaults and overrides', () => {
    expect(flagEnabled({ ENVIRONMENT: 'production' }, 'd37_prices')).toBe(true);
    expect(flagEnabled({ ENVIRONMENT: 'production', PROVIDER_FLAGS: '{"d37_prices":false}' }, 'd37_prices')).toBe(false);
    expect(flagEnabled({ ENVIRONMENT: 'production' }, 'anthropic_wif')).toBe(false);
    expect(flagEnabled({ ENVIRONMENT: 'production', PROVIDER_FLAGS: '{"anthropic_wif":true}' }, 'anthropic_wif')).toBe(true);
    expect(flagEnabled({ ENVIRONMENT: 'local', PROVIDER_FLAGS: 'not json' }, 'anthropic_wif')).toBe(true); // its local default
    expect(() => flagEnabled({}, 'nope')).toThrow(/unknown flag/);
  });
  it('parses resources by immutable id', () => {
    expect(parseResource('github', 'repo:712345678')).toMatchObject({ kind: 'repo', parts: { id: '712345678' } });
    expect(parseResource('github', 'repo:owner/name')).toBeNull();
    expect(parseResource('github', 'repo:1234567/*')).toMatchObject({ kind: 'repo', parts: { owner: '1234567' } });
    expect(parseResource('microsoft', 'drive:b!abc/path:docs/**')).toMatchObject({ kind: 'drive', parts: { id: 'b!abc', glob: 'docs/**' } });
    expect(parseResource('google', 'sheet:1AbC/range:Sheet1!A1:B9')).toMatchObject({ kind: 'sheet', parts: { id: '1AbC', range: 'Sheet1!A1:B9' } });
    expect(parseResource('google', 'mailbox:ann@example.com')).toMatchObject({ kind: 'mailbox', parts: { email: 'ann@example.com' } });
    expect(parseResource('anthropic', 'anything')).toBeNull();
  });
  it('maps actions to vendor permissions', () => {
    expect(actionFor('github', 'github:contents:write').permission).toBe('contents:write');
    expect(actionFor('microsoft', 'ms:mail:send').permission).toBe('Mail.Send');
    expect(actionFor('google', 'github:contents:write')).toBeNull();
  });
  it('shapes vendor errors and a public status view', () => {
    expect(providerError('google', 429, { reason: 'rateLimitExceeded' })).toEqual({ error: 'Google answered 429', code: 'google_429', google: { reason: 'rateLimitExceeded' } });
    const status = providerStatus({ ENVIRONMENT: 'local' });
    expect(status.providers.find(p => p.id === 'github').audience.actions).toContain('github:checks:write');
    expect(status.flags.find(f => f.id === 'd37_prices').enabled).toBe(true);
  });
});
