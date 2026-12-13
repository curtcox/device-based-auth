import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// `npm publish -w packages/<name>` packs only the package folder, so each
// published package needs its own copy of the root LICENSE. This keeps the
// copies from drifting when the root one changes.
const root = new URL('../', import.meta.url);
const rootLicense = readFileSync(new URL('LICENSE', root), 'utf8');

describe('published package licenses', () => {
  for (const name of ['verify', 'cli']) {
    it(`packages/${name} declares MIT and ships the root LICENSE`, () => {
      const pkg = JSON.parse(readFileSync(new URL(`packages/${name}/package.json`, root), 'utf8'));
      expect(pkg.license).toBe('MIT');
      expect(readFileSync(new URL(`packages/${name}/LICENSE`, root), 'utf8')).toBe(rootLicense);
    });
  }
});
