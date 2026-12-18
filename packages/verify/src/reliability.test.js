import { it, expect } from 'vitest';
import { reliabilityReport, reliabilityCheckErrors, runCheck } from './reliability.js';

const OFFICE = { lat: 38.627, lon: -90.199, radius_m: 2000 };
const T = Date.UTC(2026, 11, 1, 15) / 1000;
// At the office: network geolocation is close, the device is precise. Away: far. On a VPN at the office: the network says elsewhere.
const at = (inside, network, device, extra = {}) => ({ at: T, inside, location: { network, device }, ...extra });
const samples = [
  at(['office'], { lat: 38.63, lon: -90.2, ip: '203.0.113.9', rtt_ms: 12 }, { lat: 38.627, lon: -90.199, acc_m: 20 }, { device: 'phone' }),
  at(['office'], { lat: 38.64, lon: -90.21, ip: '203.0.113.10', rtt_ms: 15 }, { lat: 38.628, lon: -90.198, acc_m: 30 }, { device: 'laptop' }),
  at(['office'], { lat: 41.88, lon: -87.63, ip: '198.51.100.4', rtt_ms: 40 }, { lat: 38.627, lon: -90.2, acc_m: 25 }, { device: 'laptop', tags: ['vpn'] }),
  at([], { lat: 41.88, lon: -87.63, ip: '192.0.2.1', rtt_ms: 60 }, { lat: 41.88, lon: -87.63, acc_m: 15 }, { device: 'phone' }),
  // Away, but a VPN exits near the office: network evidence passes when it should not.
  at([], { lat: 38.63, lon: -90.2, ip: '203.0.113.50', rtt_ms: 55 }, { lat: 41.88, lon: -87.63, acc_m: 15 }, { device: 'phone', tags: ['vpn'], at: T + 40 * 86400 })
];
const checks = [
  { name: 'network place', area: 'office', grant: { where: { source: 'network', areas: [OFFICE] } } },
  { name: 'device place', area: 'office', grant: { where: { source: 'device', areas: [OFFICE] } } },
  { name: 'office addresses', area: 'office', grant: { net: { client: { addresses: { cidrs: ['203.0.113.0/24'] } } } } },
  { name: 'nearby', area: 'office', grant: { net: { client: { latency: { max_rtt_ms: 20 } } } } }
];

it('reports pass and false-pass rates per check, by tag, device and month', () => {
  const report = reliabilityReport(samples, checks);
  expect(report.samples).toBe(5);
  const by = Object.fromEntries(report.checks.map(c => [c.name, c]));
  expect(by['network place']).toMatchObject({ should_pass: 3, passed: 2, pass_rate: 0.667, should_fail: 2, false_passes: 1, false_pass_rate: 0.5, missed_because: { 'outside_location:network': 1 } });
  expect(by['device place']).toMatchObject({ pass_rate: 1, false_pass_rate: 0 });
  expect(by['office addresses']).toMatchObject({ passed: 2, false_passes: 1 });
  expect(by.nearby).toMatchObject({ pass_rate: 0.667, false_pass_rate: 0 });
  expect(by['network place'].by_tag).toMatchObject({ vpn: { should_pass: 1, passed: 0, should_fail: 1, false_passes: 1 }, untagged: { pass_rate: 1, false_pass_rate: 0 } });
  expect(Object.keys(by['network place'].by_month)).toEqual(['2026-12', '2027-01']);
  expect(by['device place'].by_device.laptop).toMatchObject({ should_pass: 2, passed: 2 });
});

it('rates are null without samples of that kind; unusable samples are skipped', () => {
  const report = reliabilityReport([samples[0], { at: 'x' }, null], [checks[0]]);
  expect(report.samples).toBe(1);
  expect(report.checks[0]).toMatchObject({ pass_rate: 1, false_pass_rate: null });
});

it('checks the checks', () => {
  expect(reliabilityCheckErrors([])).toHaveLength(1);
  expect(reliabilityCheckErrors([{ name: 'a', area: 'x', grant: { actions: ['a:b'] } }])[0]).toContain('where, net or when');
  expect(reliabilityCheckErrors([{ name: 'a', area: 'x', grant: { where: { source: 'network', areas: [] } } }])[0]).toContain('areas');
  expect(reliabilityCheckErrors([checks[0], checks[0]])[0]).toContain('used twice');
  expect(() => reliabilityReport(samples, [{ name: 'a' }])).toThrow('needs a name and an area');
});

it('uses resolved named lists; without them a list check fails as unavailable', () => {
  const id = 'arl_ABCDEFGHIJKLMNOPQRSTUVWXYZ'; const uri = `https://status.devicebasedauth.org/v1/areas/${id}`;
  const check = { name: 'list', area: 'office', grant: { where: { source: 'device', lists: [{ id, uri }] } } };
  expect(runCheck(check, samples[0])).toMatchObject({ pass: false, reasons: ['outside_location:device', `area_list_unavailable:${id}`] });
  expect(runCheck(check, samples[0], { area_lists: { [id]: { areas: [OFFICE] } } })).toMatchObject({ pass: true });
});
