import { it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { sha384, releaseOf, dirFor, sourceFingerprint, COPIED } from './build-frame.mjs';

it('pins every released frame file with its integrity hash', () => {
  const integrity = JSON.parse(readFileSync('frontend/frame/integrity.json', 'utf8'));
  const releases = readdirSync('frontend/frame').filter(d => /^v\d/.test(d));
  expect(Object.keys(integrity).sort()).toEqual(releases.sort());
  for (const dir of releases) {
    expect(Object.keys(integrity[dir]).sort(), dir).toEqual(['frame.js', ...COPIED].sort());
    for (const [name, hash] of Object.entries(integrity[dir])) expect(sha384(readFileSync(`frontend/frame/${dir}/${name}`)), `${dir}/${name}`).toBe(hash);
  }
  expect(releases).toContain('v1');
});

it('has released the frame\'s current sources (bump RELEASE and run node scripts/build-frame.mjs --release)', () => {
  const recorded = JSON.parse(readFileSync('packages/browser-sdk/frame/release.json', 'utf8'));
  expect(recorded).toEqual({ release: releaseOf(), source: sourceFingerprint() });
  expect(readdirSync('frontend/frame')).toContain(dirFor(releaseOf()));
  expect(dirFor('1.0')).toBe('v1');
  expect(dirFor('1.2')).toBe('v1.2');
});
