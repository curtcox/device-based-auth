import { it, expect } from 'vitest';
import { formatNetTest } from './commands/net.js';
import { cidrsFrom, formatAddressLists } from './commands/address-lists.js';

it('formats a net test', () => {
  expect(formatNetTest({ address: '203.0.113.9', rtt_ms: 21, samples: 2, grants: [{ index: 0, actions: ['a:b'], net: false, ok: true, reasons: [] }, { index: 1, actions: ['a:c'], net: true, ok: false, reasons: ['rtt_exceeded'] }] }))
    .toEqual(['Address seen: 203.0.113.9; round trip 21 ms (best of 2, signing included).', 'fails   grant 1 (a:c): rtt_exceeded']);
  expect(formatNetTest({ address: null, rtt_ms: 3, samples: 1, grants: [] })[1]).toMatch(/No grant/);
});

it('reads ranges from --cidrs or a file, and lists address lists', () => {
  expect(cidrsFrom({ cidrs: '203.0.113.0/24, 2001:db8::/32' })).toEqual(['203.0.113.0/24', '2001:db8::/32']);
  expect(cidrsFrom({ file: '# office\n203.0.113.0/24\n\n198.51.100.0/24 # vpn\n' })).toEqual(['203.0.113.0/24', '198.51.100.0/24']);
  expect(cidrsFrom({})).toBeNull();
  expect(() => cidrsFrom({ cidrs: 'a', file: 'b' })).toThrow(/not both/);
  expect(formatAddressLists([{ id: 'adl_ABCDEFGH', count: 1, ver: 2, name: 'Office' }])).toEqual(['adl_ABCDEFGH       1 range   v2  Office']);
});

it('lists certificate authorities and says how to sign a new one', async () => {
  const { formatCas, signingSteps } = await import('./commands/ca.js');
  expect(formatCas([])[0]).toMatch(/dba ca create/);
  expect(formatCas([{ id: 'ca_X', state: 'active', not_after: 1798761600, issued: 3, label: 'Fleet' }])).toEqual(['ca_X  active   until 2027-01-01      3 issued  Fleet']);
  expect(formatCas([{ id: 'ca_Y', state: 'pending', not_after: null, issued: 0, label: 'New' }])[0]).toContain('unsigned');
  const steps = signingSteps({ id: 'ca_X', label: 'Fleet' }, 'fleet.csr');
  expect(steps[1]).toContain('-in fleet.csr');
  expect(steps.at(-1)).toContain('dba ca upload ca_X --file chain.pem');
});
