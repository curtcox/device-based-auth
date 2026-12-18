import { it, expect } from 'vitest';
import { circlesFrom, windowsFrom, namedListBody, formatNamedLists, describeNamedList } from './commands/named-lists.js';
import { areaListErrors, hoursListErrors } from '../verify/src/named-lists.js';

it('reads circles and windows from the inline forms', () => {
  expect(circlesFrom('38.627,-90.199,5000; 41.88, -87.63, 2000')).toEqual([{ lat: 38.627, lon: -90.199, radius_m: 5000 }, { lat: 41.88, lon: -87.63, radius_m: 2000 }]);
  expect(() => circlesFrom('38.6,-90.2')).toThrow('LAT,LON,RADIUS_M');
  expect(windowsFrom('mon-fri 09:00-17:00; sat,sun 10:00-14:00; 22:00-06:00; fri-mon 12:00-13:00')).toEqual([
    { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' },
    { days: ['sat', 'sun'], from: '10:00', to: '14:00' },
    { from: '22:00', to: '06:00' },
    { days: ['fri', 'sat', 'sun', 'mon'], from: '12:00', to: '13:00' }
  ]);
  expect(windowsFrom('daily 00:00-24:00')).toEqual([{ from: '00:00', to: '24:00' }]);
  expect(() => windowsFrom('weekdays 09:00-17:00')).toThrow('not a day');
  expect(() => windowsFrom('mon 9-5')).toThrow('HH:MM');
});

it('builds bodies the verifier accepts, from options or a file', () => {
  const area = namedListBody('area', { circles: '38.627,-90.199,5000' });
  expect(areaListErrors(area)).toEqual([]);
  const hours = namedListBody('hours', { tz: 'America/Chicago', windows: 'mon-fri 09:00-17:00' });
  expect(hoursListErrors(hours)).toEqual([]);
  expect(namedListBody('hours', { tz: 'UTC' }, '[{"from":"09:00","to":"17:00"}]')).toEqual({ tz: 'UTC', windows: [{ from: '09:00', to: '17:00' }] });
  expect(namedListBody('hours', {}, '{"tz":"UTC","windows":[{"from":"09:00","to":"17:00"}]}').tz).toBe('UTC');
  expect(namedListBody('area', {}, '{"areas":[{"lat":1,"lon":2,"radius_m":3}]}')).toEqual({ areas: [{ lat: 1, lon: 2, radius_m: 3 }] });
  expect(() => namedListBody('hours', {}, '[]')).toThrow('--tz');
  expect(() => namedListBody('hours', { windows: 'mon 09:00-17:00' })).toThrow('--tz');
  expect(() => namedListBody('area', { circles: '1,2,3' }, '[]')).toThrow('not both');
  expect(() => namedListBody('area', {}, 'not json')).toThrow('JSON');
  expect(namedListBody('area', {})).toBeNull();
});

it('formats lists', () => {
  expect(formatNamedLists('area', [])[0]).toContain('dba area-lists create');
  expect(formatNamedLists('hours', [{ id: 'hrl_X', ver: 2, name: 'Opening' }])).toEqual(['hrl_X  v2  Opening']);
  expect(describeNamedList('area', { areas: [{ lat: 1, lon: 2, radius_m: 3 }, { polygon: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }] }] })).toEqual(['1,2 within 3 m', 'polygon of 3 corners from 0,0']);
  expect(describeNamedList('hours', { tz: 'UTC', windows: [{ from: '09:00', to: '17:00' }] })).toEqual(['in UTC:', 'daily 09:00-17:00']);
});
