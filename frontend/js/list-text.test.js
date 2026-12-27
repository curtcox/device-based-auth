import { expect, it } from 'vitest';
import { entriesFrom, linesFrom } from './list-text.js';

it('reads circles and shapes, and writes them back the same', () => {
  const text = '38.627, -90.199, 500\n38.6, -90.2; 38.7, -90.2; 38.7, -90.1';
  const areas = entriesFrom('area', `# offices\n${text}   # the depot\n\n`);
  expect(areas).toEqual([{ lat: 38.627, lon: -90.199, radius_m: 500 }, { polygon: [{ lat: 38.6, lon: -90.2 }, { lat: 38.7, lon: -90.2 }, { lat: 38.7, lon: -90.1 }] }]);
  expect(linesFrom('area', areas)).toBe(text);
});

it('reads days and times, with ranges that wrap past Saturday', () => {
  const windows = entriesFrom('hours', 'Mon-Fri 09:00-17:00\nsat,sun 10:00 - 14:00\nfri-mon 20:00-23:00\ndaily 22:00-06:00\n12:00-13:00');
  expect(windows).toEqual([
    { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }, { days: ['sat', 'sun'], from: '10:00', to: '14:00' },
    { days: ['fri', 'sat', 'sun', 'mon'], from: '20:00', to: '23:00' }, { from: '22:00', to: '06:00' }, { from: '12:00', to: '13:00' }
  ]);
  expect(linesFrom('hours', windows)).toBe('mon-fri 09:00-17:00\nsat,sun 10:00-14:00\nfri-mon 20:00-23:00\ndaily 22:00-06:00\ndaily 12:00-13:00');
});

it('says which line it cannot read', () => {
  for (const line of ['38.6, -90.2', '38.6, north, 5', '38.6, , 5', '38.6, -90.2; 38.7']) expect(() => entriesFrom('area', line)).toThrow(line);
  for (const line of ['mon-fri', 'noon 09:00-17:00', '9:00-17:00', 'mon-fri 09:00']) expect(() => entriesFrom('hours', line)).toThrow(line);
});

it('keeps the entries it is given as they were stored, however their days are ordered', () => {
  const before = [{ days: ['fri', 'mon'], from: '09:00', to: '17:00' }, { from: '01:00', to: '02:00' }];
  expect(entriesFrom('hours', linesFrom('hours', before).split('\n')[0], before)).toEqual([before[0]]);
  expect(entriesFrom('hours', 'fri,mon 09:00-17:00', before)[0]).toBe(before[0]);
});
