import { it, expect } from 'vitest';
import { buildSample, deviceReading, parseSamples, formatReport } from './commands/location.js';
import { reliabilityReport } from '@devicebasedauth/verify';

const result = { address: '203.0.113.9', network: { country: 'US', region: 'US-MO', lat: 38.63, lon: -90.2 }, rtt_ms: 14, samples: 1, grants: [] };

it('builds labelled samples from a net test', () => {
  expect(buildSample(result, { inside: 'office,hq', tag: 'vpn', 'device-at': '38.627,-90.199,20' }, { at: 100, device: 'dev_1' })).toEqual({
    at: 100, device: 'dev_1', inside: ['office', 'hq'], tags: ['vpn'],
    location: { network: { country: 'US', region: 'US-MO', lat: 38.63, lon: -90.2, ip: '203.0.113.9', rtt_ms: 14 }, device: { lat: 38.627, lon: -90.199, acc_m: 20 } }
  });
  expect(buildSample({ rtt_ms: 30, network: null }, { away: true }, { at: 1 })).toMatchObject({ inside: [], location: { network: { rtt_ms: 30 } } });
  expect(() => buildSample(result, {}, { at: 1 })).toThrow('--inside');
  expect(() => buildSample(result, { inside: 'a', away: true }, { at: 1 })).toThrow('--inside');
  expect(() => buildSample(result, { inside: 'bad name' }, { at: 1 })).toThrow('letters');
  expect(() => deviceReading('91,0,5')).toThrow('LAT,LON');
});

it('reads samples and formats a report', () => {
  const lines = [JSON.stringify(buildSample(result, { inside: 'office' }, { at: 1_764_600_000, device: 'd' })), 'not json', '', JSON.stringify(buildSample({ ...result, network: { lat: 41.88, lon: -87.63 } }, { away: true, tag: 'vpn' }, { at: 1_764_600_100, device: 'd' }))].join('\n');
  const samples = parseSamples(lines);
  expect(samples).toHaveLength(2);
  const report = reliabilityReport(samples, [{ name: 'network place', area: 'office', grant: { where: { source: 'network', areas: [{ lat: 38.627, lon: -90.199, radius_m: 5000 }] } } }]);
  expect(formatReport(report)).toEqual([
    '2 samples. Pass rate: passes when inside; false passes: passes when not.',
    'network place (office): pass rate 100% of 1, false passes   0% of 1',
    '    vpn: pass rate    – of 0, false passes   0% of 1'
  ]);
  expect(formatReport({ samples: 0, checks: [] })[0]).toContain('No samples yet');
});
