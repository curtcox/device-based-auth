import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { publicConfig } from '../api/service-info.js';
import { testEnv } from '../../test-utils/env.js';
import { problemReportSettings } from './problem-reports.js';

const key = { kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'b'.repeat(43) };
const valid = { topic: '@example/app-reports', key, days: 30 };
const parse = value => problemReportSettings(JSON.stringify(value));

it('accepts exactly a topic, a public key and the days a report is kept', () => {
  expect(parse(valid)).toEqual(valid);
});

it('turns reports off when anything is missing, unknown or malformed', () => {
  for (const text of [undefined, null, '', ' ', 'null', '[]', '"x"', '{']) expect(problemReportSettings(text), String(text)).toBeNull();
  for (const wrong of [
    { topic: undefined }, { topic: 'app-reports' }, { topic: '@Example/app' }, { topic: '@example/app reports' }, { topic: ['@example/app'] },
    { key: undefined }, { key: 'text' }, { key: [key] }, { key: { ...key, d: 'c'.repeat(43) } }, { key: { ...key, kid: 'k' } },
    { key: { ...key, kty: 'RSA' } }, { key: { ...key, crv: 'P-384' } }, { key: { ...key, x: 'short' } }, { key: { ...key, y: undefined } },
    { days: undefined }, { days: '30' }, { days: 0 }, { days: 91 }, { days: 1.5 }, { relay: 'https://example.com' }
  ]) expect(parse({ ...valid, ...wrong }), JSON.stringify(wrong)).toBeNull();
});

it('tells the pages where reports go only when this server says so', async () => {
  const env = await testEnv();
  const reports = async value => (await publicConfig({ ...env, PROBLEM_REPORTS: value })).problem_reports;
  expect(await reports(undefined)).toBeNull();
  expect(await reports(JSON.stringify({ ...valid, key: { ...key, d: 'c'.repeat(43) } }))).toBeNull();
  expect(await reports(JSON.stringify(valid))).toEqual(valid);
});

// A fork deploys these files, so a topic in them would send its people's reports to this operator.
it('names no topic in the files a fork deploys', () => {
  for (const file of ['wrangler.toml', 'wrangler.local.toml']) expect(readFileSync(file, 'utf8'), file).not.toMatch(/^\s*PROBLEM_REPORTS/m);
});

// Copied from https://subetha.us/sdk/v0.1.0/reports.js (subetha fda618b, MIT). Replace both only with another release.
it('keeps the vendored SubEtha reports client identical to its v0.1.0 release', () => {
  for (const at of ['frontend/vendor/subetha-reports', 'packages/cli/vendor/subetha-reports']) {
    expect(createHash('sha256').update(readFileSync(`${at}/reports.js`)).digest('hex'), at).toBe('7b60a867e95a2e853d42538bc038ac06d96ddc04df028d3f9d488d1ff27d423c');
    expect(readFileSync(`${at}/LICENSE`, 'utf8')).toContain('MIT License');
  }
});
