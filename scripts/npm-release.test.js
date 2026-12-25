import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PACKAGES, changedFiles, manifestOf, publishedTarball } from './npm-release.mjs';

const files = entries => new Map(Object.entries(entries));
const workflow = readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8');

describe('npm releases', () => {
  it('finds files changed, added and removed since a release', () => {
    expect(changedFiles(files({ a: '1', b: '1' }), files({ a: '1', b: '1' }))).toEqual([]);
    expect(changedFiles(files({ a: '1', b: '1', c: '1' }), files({ a: '1', b: '2', d: '1' }))).toEqual(['b', 'c', 'd']);
  });

  it('tells a version npm lacks from an answer it cannot use', async () => {
    const npm = (status, body) => async url => String(url).endsWith('.tgz') ? new Response('bytes') : Response.json(body, { status });
    const cli = { name: '@devicebasedauth/cli', version: '1.0.0' };
    const versions = { '1.0.0': { dist: { tarball: 'https://registry.npmjs.org/x.tgz' } } };
    expect(await publishedTarball(cli, npm(404, {}))).toBeNull();
    expect(await publishedTarball({ ...cli, version: '2.0.0' }, npm(200, { versions }))).toBeNull();
    expect(String(await publishedTarball(cli, npm(200, { versions })))).toBe('bytes');
    await expect(publishedTarball(cli, npm(503, {}))).rejects.toThrow(/503/);
  });

  it('publishes the verifier the CLI pins, before the CLI', () => {
    expect(PACKAGES).toEqual(['verify', 'cli']);
    expect(manifestOf('cli').dependencies['@devicebasedauth/verify']).toBe(manifestOf('verify').version);
  });

  it('packs every module of the CLI, and names no file that is gone', () => {
    const dir = new URL('../packages/cli/', import.meta.url);
    const packed = manifestOf('cli').files;
    expect(packed.filter(path => !existsSync(new URL(path, dir)))).toEqual([]);
    expect(readdirSync(dir).filter(name => name.endsWith('.js') && !name.endsWith('.test.js') && !packed.includes(name))).toEqual([]);
  });

  it('publishes from main only, with no npm token', () => {
    expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
    expect(workflow).toContain('environment: npm');
    expect(workflow).toContain('id-token: write');
    expect(workflow).not.toMatch(/secrets\.|NODE_AUTH_TOKEN/);
  });
});
