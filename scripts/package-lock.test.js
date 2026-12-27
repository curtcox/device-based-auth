// CI installs with `npm ci`, which refuses a package-lock.json that does not match the packages: found here, before a push.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const at = path => new URL(`../${path}`, import.meta.url);
const read = path => JSON.parse(readFileSync(at(path), 'utf8'));
const folders = readdirSync(at('packages')).map(name => `packages/${name}`).filter(folder => existsSync(at(`${folder}/package.json`)));

it('package-lock.json describes the packages as they are', () => {
  const { packages } = read('package-lock.json');
  const root = read('package.json');
  for (const folder of ['', ...folders]) {
    const { version, dependencies, devDependencies } = folder ? read(`${folder}/package.json`) : root;
    expect(packages[folder], folder || 'the root').toMatchObject({ ...(version ? { version } : {}), ...(dependencies ? { dependencies } : {}), ...(devDependencies ? { devDependencies } : {}) });
  }
});
