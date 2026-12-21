import { it, expect } from 'vitest';
import { analyse, trackedFiles } from './unused-exports.mjs';

// ^unused-exports: an export in src/ that nothing imports is either dead or should not be exported.
it('leaves no export in src/ that nothing imports', () => {
  const files = trackedFiles();
  expect(files.filter(f => f.startsWith('src/')).length).toBeGreaterThan(300);
  expect(analyse(files)).toEqual([]);
});

it('counts an import from another file as a use, and nothing else', () => {
  expect(analyse(['src/utils/errors.js'])).toEqual(expect.arrayContaining(['src/utils/errors.js assert']));
  expect(analyse(['src/utils/errors.js', 'src/index.js']).filter(line => line.endsWith(' assert'))).toEqual([]);
});
