import { describe, it, expect } from 'vitest';
import { agentKeyBody, agentKeyId, capOption, daysOption, formatAgentKeys, reverifyDevice, withRecentSignIn, ApiError } from './lib.js';

// `dba agent-key` (task B17 VX9): option checks, the list it prints, and re-verification.

describe('agent-key options', () => {
  it('builds the create body from repeated or comma-separated actions', () => {
    expect(agentKeyBody({ name: ' ci bot ', actions: ['hashbin:content:write', 'cronly:jobs:read,hashbin:content:write'], days: 7, cap: 5_000_000 }))
      .toEqual({ name: 'ci bot', actions: ['hashbin:content:write', 'cronly:jobs:read'], days: 7, monthly_cap_microdollars: 5_000_000 });
    expect(agentKeyBody({ name: 'x', actions: ['hashbin:content:read'] })).toEqual({ name: 'x', actions: ['hashbin:content:read'] });
    expect(() => agentKeyBody({ actions: ['hashbin:content:read'] })).toThrow(/--name/);
    expect(() => agentKeyBody({ name: 'x' })).toThrow(/--action/);
    expect(() => agentKeyBody({ name: 'x', actions: ['write everything'] })).toThrow(/not a site action/);
  });

  it('names the websites with hashbin:apps:register, and only with it', () => {
    const actions = ['hashbin:apps:register'];
    expect(agentKeyBody({ name: 'x', actions, websites: ['https://you.example/', 'https://you.github.io,https://you.example'], sharedWebsites: true }))
      .toEqual({ name: 'x', actions, app_websites: ['https://you.example', 'https://you.github.io'], app_websites_shared: true });
    expect(agentKeyBody({ name: 'x', actions, websites: ['https://you.example'] })).toMatchObject({ app_websites_shared: false });
    expect(() => agentKeyBody({ name: 'x', actions })).toThrow(/go together/);
    expect(() => agentKeyBody({ name: 'x', actions: ['hashbin:apps:read'], websites: ['https://you.example'] })).toThrow(/go together/);
    expect(() => agentKeyBody({ name: 'x', actions: ['hashbin:apps:read'], sharedWebsites: true })).toThrow(/goes with --website/);
    for (const bad of ['http://you.example', 'https://you.example/app', 'you.example']) expect(() => agentKeyBody({ name: 'x', actions, websites: [bad] }), bad).toThrow(/https:\/\/you\.example/);
  });

  it('reads --days and --cap (dollars, or none for no cap)', () => {
    expect(daysOption(undefined)).toBeUndefined();
    expect(daysOption('30')).toBe(30);
    expect(() => daysOption('91')).toThrow(/1 to 90/);
    expect(() => daysOption('1.5')).toThrow();
    expect(capOption(undefined)).toBeUndefined();
    expect(capOption('none')).toBeNull();
    expect(capOption('2.50')).toBe(2_500_000);
    expect(capOption('0.000001')).toBe(1);
    expect(() => capOption('0')).toThrow(/more than 0/);
    expect(() => capOption('1001')).toThrow(/1000/);
    expect(() => capOption('$5')).toThrow(/US dollars/);
  });

  it('checks agent key ids', () => {
    expect(agentKeyId('crd_0123456789AB', 'usage')).toBe('crd_0123456789AB');
    expect(() => agentKeyId(undefined, 'Usage: x')).toThrow('Usage: x');
    expect(() => agentKeyId('../x', 'usage')).toThrow(/not an agent key id/);
  });
});

describe('agent-key list', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  it('shows state, sites, expiry and spend against the cap, without control characters', () => {
    const lines = formatAgentKeys([
      { cid: 'crd_aaaaaaaa', name: 'ci\u001b[31m bot', sites: ['hashbin.org'], expires_at: now / 1000 + 86400, revoked_at: null, cap_microdollars: 5_000_000, spent_this_month_microdollars: 1_250_000 },
      { cid: 'crd_bbbbbbbb', name: 'old', sites: ['cronly.org', 'subetha.us'], expires_at: now / 1000 - 1, revoked_at: null, cap_microdollars: null, spent_this_month_microdollars: 0 },
      { cid: 'crd_cccccccc', name: 'gone', sites: [], expires_at: now / 1000 + 86400, revoked_at: 1, cap_microdollars: null, spent_this_month_microdollars: 17 }
    ], now);
    expect(lines[0]).toBe('crd_aaaaaaaa  live     ci[31m bot  hashbin.org  until 2026-12-04  $1.25 of $5.00 this month');
    expect(lines[1]).toMatch(/expired .* cronly\.org, subetha\.us .* \$0\.00 this month$/);
    expect(lines[2]).toMatch(/revoked .* \$0\.000017 this month$/);
    expect(formatAgentKeys([{ cid: 'crd_dddddddd', name: 'apps', sites: ['hashbin.org'], expires_at: now / 1000 + 86400, app_websites: ['https://you.example'] }], now)[0]).toMatch(/apps on https:\/\/you\.example$/);
    expect(formatAgentKeys([])[0]).toMatch(/No agent keys/);
  });
});

describe('re-verifying before create', () => {
  const device = { key: {}, credential: 'c' };
  const clientAnswering = answers => {
    const calls = [];
    return { calls, request: async (method, path) => { calls.push(`${method} ${path}`); const next = answers.shift(); if (next instanceof Error) throw next; return next; } };
  };

  it('asks the gates once, waits for them, then sends the request again', async () => {
    const client = clientAnswering([
      new ApiError('needs recent sign-in', 'reverification_required', 403),
      { status: 'pending', gate_request: { number: '42', retry_after: 1 } },
      { status: 'reverified', until: 1 },
      { cid: 'crd_x' }
    ]);
    const told = [];
    const result = await withRecentSignIn(client, device, () => client.request('POST', '/api/v1/agent-keys'), { onPending: r => told.push(r.number), sleep: async () => {} });
    expect(result).toEqual({ cid: 'crd_x' });
    expect(told).toEqual(['42']);
    expect(client.calls).toEqual(['POST /api/v1/agent-keys', 'POST /api/v1/session/reverify', 'POST /api/v1/session/reverify', 'POST /api/v1/agent-keys']);
  });

  it('passes other errors through and stops on denial or timeout', async () => {
    await expect(withRecentSignIn(clientAnswering([]), device, async () => { throw new ApiError('low', 'insufficient_balance', 402); })).rejects.toMatchObject({ code: 'insufficient_balance' });
    await expect(reverifyDevice(clientAnswering([{ status: 'denied', code: 'gate_denied' }]), device)).rejects.toMatchObject({ code: 'gate_denied' });
    let t = 0;
    await expect(reverifyDevice(clientAnswering([{ status: 'pending', gate_request: { retry_after: 5 } }, { status: 'pending', gate_request: { retry_after: 5 } }]), device, { waitSeconds: 6, clock: () => t, sleep: async ms => { t += ms; } })).rejects.toMatchObject({ code: 'reverify_timeout' });
  });
});
