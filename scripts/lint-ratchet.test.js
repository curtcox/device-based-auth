import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { CHECKS, BASELINE_PATH, countRatcheted, compare, tighten, totals, excess, cloneResults, summaryTable } from './lint-ratchet.mjs';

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
    expect(tighten({ 'name-keyed-branching': { 'src/a.js': 5, 'src/c.js': 4 } }, baseline)['name-keyed-branching']).toEqual({ 'src/a.js': 2 });
    expect(tighten({ 'name-keyed-branching': { 'src/a.js': 1, 'src/b.js': 1 } }, baseline)['name-keyed-branching']).toEqual({ 'src/a.js': 1, 'src/b.js': 1 });
    expect(tighten({}, baseline).complexity).toEqual({});
  });

  it('weighs a complexity or size message by how far it is over its limit', () => {
    const fetch = { ruleId: 'complexity', severity: 2, message: "Method 'fetch' has a complexity of 57. Maximum allowed is 20." };
    const deep = { ruleId: 'max-depth', severity: 2, message: 'Blocks are nested too deeply (5). Maximum allowed is 4.' };
    const named = { ruleId: 'max-params', severity: 2, message: "Function 'op_v2' has too many parameters (7). Maximum allowed is 6." };
    expect([fetch, deep, named].map(excess)).toEqual([37, 1, 1]);
    const { counts } = countRatcheted([{ filePath: 'src/a.js', messages: [fetch, deep, deep] }]);
    expect([counts.complexity['src/a.js'], counts['max-depth']['src/a.js']]).toEqual([37, 2]);
    // The same function grown by one decision point fails against the old baseline.
    expect(compare({ complexity: { 'src/a.js': 38 } }, { complexity: { 'src/a.js': 37 } }).grew).toHaveLength(1);
  });

  it('counts copied code in lines on both sides of each clone', () => {
    const report = { duplicates: [{ lines: 12, firstFile: { name: 'src/a.js', start: 3 }, secondFile: { name: 'src/b.js', start: 40 } }, { lines: 8, firstFile: { name: 'src/a.js', start: 90 }, secondFile: { name: 'src/a.js', start: 120 } }] };
    const { counts, results } = countRatcheted(cloneResults(report));
    expect(counts.duplication).toEqual({ 'src/a.js': 28, 'src/b.js': 12 });
    expect(results.every(r => r.messages.length === 0)).toBe(true);
  });

  it('reports each check against its baseline for the CI summary', () => {
    const table = summaryTable({ complexity: { 'src/a.js': 5 }, 'max-depth': { 'src/a.js': 3 } }, { complexity: { 'src/a.js': 5 }, 'max-depth': { 'src/a.js': 1 }, 'max-params': { 'src/a.js': 2 } });
    expect(table).toContain('| complexity | 5 | 5 | held |');
    expect(table).toContain('| max-depth | 3 | 1 | rose |');
    expect(table).toMatch(/\| max-params \| 0 \| 2 \| fell/);
    expect(table).toContain('| name-keyed-branching | 0 | 0 | clear |');
  });

  it('has a baseline entry for every check', () => {
    const { checks } = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
    expect(Object.keys(checks).sort()).toEqual(CHECKS.map(c => c.name).sort());
  });
});
