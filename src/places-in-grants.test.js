import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll } from '../test-utils/env.js';
import { inspectCredential, describeGrant } from '../packages/verify/src/index.js';
import { fund, verifierFor, requestWith } from '../test-utils/integration.js';

// Polygon areas (^polygon-areas, spec/evaluation.md §3.4): issued as vocabulary 2 and checked
// offline by verifiers, like circles.

let env;
beforeEach(async () => { env = await testEnv(); });
const BOX = { polygon: [{ lat: 38.4, lon: -90.6 }, { lat: 38.4, lon: -90 }, { lat: 38.9, lon: -90 }, { lat: 38.9, lon: -90.6 }] };

describe('polygon areas', () => {
  it('issues a polygon as vocabulary 2 and verifiers check it offline', async () => {
    await fund(env, 'alice');
    const device = await newDevice();
    const grants = [{ actions: ['hashbin:content:write'], where: { source: 'network', areas: [BOX] } }];
    const { approve } = await enroll(env, 'alice', device, { grants });
    expect(inspectCredential(approve.body.credential).payload).toMatchObject({ ver: 2, grants });
    const verifier = verifierFor(env);
    const at = async (lat, lon) => verifier.verifyRequest(await requestWith(device, approve.body.credential), { action: 'hashbin:content:write', location: { network: { lat, lon } } });
    expect(await at(38.627, -90.199)).toMatchObject({ allow: true });
    expect(await at(41.88, -87.63)).toMatchObject({ allow: false, reasons: [['outside_location:network']] });
  });

  it('refuses malformed polygons before issuing', async () => {
    await fund(env, 'alice');
    const device = await newDevice();
    for (const polygon of [BOX.polygon.slice(0, 2), [...BOX.polygon, { lat: 1, lon: 1, alt: 3 }], [{ lat: 0, lon: 0 }, { lat: 10, lon: 100 }, { lat: 0, lon: -100 }]]) {
      const res = await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], where: { source: 'network', areas: [{ polygon }] } }] } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_grants');
    }
  });

  it('describes a polygon in plain English', () => {
    expect(describeGrant({ actions: ['hashbin:content:write'], where: { source: 'device', areas: [BOX] } })).toContain('inside a 4-corner area starting at 38.4,-90.6 (as reported by the device)');
  });

  it('refuses a named area or hours list that is not one of the account\'s lists', async () => {
    await fund(env, 'alice');
    const device = await newDevice();
    for (const [grant, code] of [[{ where: { source: 'network', lists: [{ id: 'arl_OFFICES001', uri: 'https://status.devicebasedauth.org/v1/areas/arl_OFFICES001' }] } }, 'unknown_area_list'],
      [{ when: { lists: [{ id: 'hrl_OPENING01', uri: 'https://status.devicebasedauth.org/v1/hours/hrl_OPENING01' }] } }, 'unknown_hours_list']]) {
      const res = await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], ...grant }] } });
      expect(res.body.code).toBe(code);
    }
  });
});
