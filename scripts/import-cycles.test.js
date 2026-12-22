import { it, expect } from 'vitest';
import { cyclesInGraph, findCycles, trackedFiles } from './import-cycles.mjs';

// ^no-import-cycles: keep the static import graph acyclic across src/, packages/, scripts/ and frontend/js/.
it('has no circular imports across tracked JS modules', () => {
  const files = trackedFiles();
  expect(files.filter(f => f.startsWith('src/')).length).toBeGreaterThan(300);
  expect(findCycles(files)).toEqual([]);
});

it('detects 2-node, multi-node and self cycles while allowing DAGs', () => {
  const dag = new Map([['a.js', ['b.js', 'c.js']], ['b.js', ['c.js']], ['c.js', []]]);
  expect(cyclesInGraph(dag)).toEqual([]);

  const cyclic = new Map([['a.js', ['b.js']], ['b.js', ['c.js']], ['c.js', ['a.js']], ['d.js', ['d.js']], ['e.js', ['a.js']]]);
  expect(cyclesInGraph(cyclic)).toEqual([['a.js', 'b.js', 'c.js'], ['d.js']]);
});
