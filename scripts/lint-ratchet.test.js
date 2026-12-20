import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { CHECKS, BASELINE_PATH, countRatcheted, compare, tighten, totals } from './lint-ratchet.mjs';

const branch = { ruleId: 'no-restricted-syntax', severity: 2, message: 'Name-keyed branching: give the route an attribute' };
const stdin = { ruleId: 'no-restricted-syntax', severity: 2, message: 'readFile(0) fails on a piped stdin' };
const unused = { ruleId: 'no-unused-vars', severity: 2, message: "'x' is defined but never used." };

describe('lint ratchet', () => {
  it('counts ratcheted messages per file and leaves the others as errors', () => {
    const { counts, results } = countRatcheted([
      { filePath: 'src/a.js', messages: [branch, branch, unused] },
      { filePath: 'src/b.js', messages: [stdin] },
    ]);
    expect(counts['name-keyed-branching']).toEqual({ 'src/a.js': 2 });
    expect(results.map(r => [r.messages.length, r.errorCount])).toEqual([[1, 1], [1, 1]]);
    expect(totals(counts)['name-keyed-branching']).toBe(2);
  });

  it('fails a count that rose or appeared, and one that fell until the baseline is lowered', () => {
    const baseline = { 'name-keyed-branching': { 'src/a.js': 2, 'src/b.js': 1 } };
    const { grew, fell } = compare({ 'name-keyed-branching': { 'src/a.js': 3, 'src/c.js': 1 } }, baseline);
    expect(grew.map(g => [g.file, g.now, g.allowed])).toEqual([['src/a.js', 3, 2], ['src/c.js', 1, 0]]);
    expect(fell.map(f => [f.file, f.now, f.allowed])).toEqual([['src/b.js', 0, 1]]);
    expect(compare({ 'name-keyed-branching': { 'src/a.js': 2, 'src/b.js': 1 } }, baseline)).toEqual({ grew: [], fell: [] });
  });

  it('only lowers or drops baseline entries', () => {
    const baseline = { 'name-keyed-branching': { 'src/a.js': 2, 'src/b.js': 1 } };
    expect(tighten({ 'name-keyed-branching': { 'src/a.js': 5, 'src/c.js': 4 } }, baseline)).toEqual({ 'name-keyed-branching': { 'src/a.js': 2 } });
    expect(tighten({ 'name-keyed-branching': { 'src/a.js': 1, 'src/b.js': 1 } }, baseline)).toEqual({ 'name-keyed-branching': { 'src/a.js': 1, 'src/b.js': 1 } });
  });

  it('has a baseline entry for every check', () => {
    const { checks } = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
    expect(Object.keys(checks).sort()).toEqual(CHECKS.map(c => c.name).sort());
  });
});
