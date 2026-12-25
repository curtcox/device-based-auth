import { it, expect } from 'vitest';
import { analyse, trackedFiles } from './unused-exports.mjs';

const files = trackedFiles();
const all = analyse(files);

// ^unused-exports: an export that nothing imports is either dead or should not be exported.
it('leaves no export that nothing imports, in the Worker, the pages, the scripts and the test helpers', () => {
  expect(files.filter(f => f.startsWith('src/')).length).toBeGreaterThan(300);
  expect(all.unused).toEqual([]);
});

// ^test-only-code: delivery of paid event subscriptions was built and tested, and nothing ever called it.
it('leaves no code that only tests use', () => {
  expect(all.testOnly).toEqual([]);
});

it('counts an import from another file as a use, and nothing else', () => {
  expect(analyse(['src/utils/errors.js']).unused).toEqual(expect.arrayContaining(['src/utils/errors.js assert']));
  expect(analyse(['src/utils/errors.js', 'src/index.js']).unused.filter(line => line.endsWith(' assert'))).toEqual([]);
});

it('tells what only tests import, unless its own module uses it or it is there for tests', () => {
  expect(analyse(['src/utils/public-host.js', 'src/utils/public-host.test.js']).testOnly).toEqual(['src/utils/public-host.js isPublicHost']);
  // tlv is used by the encoders beside it; passesFloor is a rule the tests apply.
  expect(analyse(['src/services/der.js', 'test-utils/der.js']).testOnly).not.toContain('src/services/der.js tlv');
  expect(analyse(['src/utils/pricing.js', 'src/broker.test.js']).testOnly).not.toContain('src/utils/pricing.js passesFloor');
});

it('follows a page\'s import from the site root', () => {
  expect(analyse(['frontend/js/errors.js', ...files.filter(f => f.startsWith('frontend/tests/'))]).unused).not.toContain('frontend/js/errors.js errorDocsUrl');
});
