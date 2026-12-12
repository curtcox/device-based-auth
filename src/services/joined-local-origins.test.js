import { expect, it } from 'vitest';
import { joinedEndpoint } from './joined-local-origins.js';

const site = { name: 'hashbin.org' };
const endpoint = 'https://hashbin.org/api/dba/summary?credentials=crd_example';
const origins = { 'hashbin.org': 'http://localhost:8788', 'cronly.org': 'http://127.0.0.1:8789', 'subetha.us': 'http://[::1]:8790' };
const env = value => ({ ENVIRONMENT: 'local', LOCAL_JOINED_ORIGINS: JSON.stringify(value) });

it('uses real loopback siblings without changing audience names, paths or filters', () => {
  expect(joinedEndpoint(env(origins), site, endpoint)).toBe('http://localhost:8788/api/dba/summary?credentials=crd_example');
  expect(joinedEndpoint(env(origins), site, 'https://hashbin.org/account#dba')).toBe('http://localhost:8788/account#dba');
});
it('ignores local overrides in production and staging', () => {
  for (const ENVIRONMENT of ['production', 'staging']) expect(joinedEndpoint({ ...env(origins), ENVIRONMENT }, site, endpoint)).toBe(endpoint);
});
it('fails closed for incomplete mappings and non-loopback or ambiguous destinations', () => {
  for (const value of [null, [], {}, { ...origins, extra: 'http://localhost:1' }, { ...origins, 'hashbin.org': 'https://hashbin.org' }, ...['http://localhost.evil.test:1', 'http://localhost:1/path', 'http://localhost:1/', 'http://user@localhost:1', 'http://localhost:1?x', 'http://localhost:1#x', 'file:///tmp/local'].map(origin => ({ ...origins, 'hashbin.org': origin }))]) {
    expect(() => joinedEndpoint(env(value), site, endpoint)).toThrow();
  }
  expect(() => joinedEndpoint({ ENVIRONMENT: 'local', LOCAL_JOINED_ORIGINS: '{' }, site, endpoint)).toThrow();
});

it('keeps an unconfigured local tally link on loopback and accepts an explicit ledger origin', () => {
  const ledger = { name: 'tally.devicebasedauth.org' };
  const summary = 'https://tally.devicebasedauth.org/v1/dba/summary';
  expect(joinedEndpoint(env(origins), ledger, summary)).toBe('http://localhost:8790/v1/dba/summary');
  expect(joinedEndpoint(env({ ...origins, [ledger.name]: 'http://localhost:18874' }), ledger, summary)).toBe('http://localhost:18874/v1/dba/summary');
});
