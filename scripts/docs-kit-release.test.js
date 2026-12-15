import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { KIT_VERSION } from '../packages/docs-kit/node/build.mjs';
import { releaseFiles, integrity, releaseProblems, sri } from '../packages/docs-kit/node/release.mjs';
import { siteManifests } from './sync-docs-manifests.mjs';

const DIR = 'frontend/docs-kit';
const releaseDirs = () => readdirSync(DIR).filter(name => /^v\d+\.\d+\.\d+$/.test(name)).sort();
const filesOf = dir => new Map(readdirSync(join(DIR, dir), { recursive: true }).filter(name => !statSync(join(DIR, dir, name)).isDirectory()).map(name => [name, readFileSync(join(DIR, dir, name), 'utf8')]));

describe('docs kit releases (DX6, interactive_docs §8)', () => {
  it('pins every release, and every release still matches its integrity list', () => {
    const releases = JSON.parse(readFileSync(join(DIR, 'releases.json'), 'utf8'));
    expect(Object.keys(releases.releases).sort()).toEqual(releaseDirs());
    for (const dir of releaseDirs()) expect(releaseProblems(filesOf(dir), dir.slice(1), releases.releases[dir]), dir).toEqual([]);
  });

  it('has released the current kit version, and its sources have not changed since (bump KIT_VERSION and run node scripts/release-docs-kit.mjs)', () => {
    const released = filesOf(`v${KIT_VERSION}`);
    released.delete('integrity.json');
    expect([...released.keys()].sort()).toEqual([...releaseFiles().keys()].sort());
    for (const [name, content] of releaseFiles()) expect(released.get(name), name).toBe(content);
  });

  it('refuses a tampered, incomplete, padded or unpinned release', () => {
    const files = new Map([['a.js', 'export const a = 1;\n'], ['kit.css', 'body{}\n']]);
    const list = `${JSON.stringify(integrity(files, '1.2.3'))}\n`;
    const good = new Map([...files, ['integrity.json', list]]);
    expect(releaseProblems(good, '1.2.3', sri(list))).toEqual([]);
    expect(releaseProblems(new Map([...good, ['a.js', 'export const a = 2;\n']]), '1.2.3')).toEqual(['a.js does not match its integrity hash']);
    expect(releaseProblems(new Map([...good].filter(([name]) => name !== 'kit.css')), '1.2.3')).toEqual(['kit.css is missing']);
    expect(releaseProblems(new Map([...good, ['extra.js', '']]), '1.2.3')).toEqual(['extra.js is not in integrity.json']);
    expect(releaseProblems(good, '1.2.3', 'sha384-other')).toEqual(['integrity.json does not match the hash pinned in releases.json']);
    expect(releaseProblems(good, '1.2.4')[0]).toMatch(/not the list for v1\.2\.4/);
  });
});

describe('sibling manifest sync (§7, Q6)', () => {
  const head = { format: 'dba-docs/1', site: 'cronly', origin: 'https://cronly.org', generated_by: 'test' };
  const entry = { id: 'cronly:concept/job', kind: 'concept', site: 'cronly', title: 'Job', summary: 'A scheduled call.', url: '/docs/concepts/job.html', status: 'stable', links: {} };
  it('keeps each shard as its own validated file', async () => {
    const files = { '/docs/manifest.json': { ...head, shards: ['/docs/manifest-a.json', '/docs/manifest-b.json'] }, '/docs/manifest-a.json': { ...head, entries: [entry] }, '/docs/manifest-b.json': { ...head, entries: [{ ...entry, id: 'cronly:concept/run', title: 'Run' }] } };
    const out = await siteManifests('cronly', async (_site, path) => files[path]);
    expect([...out.keys()]).toEqual(['cronly-1.json', 'cronly-2.json']);
    expect(JSON.parse(out.get('cronly-2.json')).entries[0].id).toBe('cronly:concept/run');
  });
  it('refuses a manifest for the wrong site or with invalid entries', async () => {
    await expect(siteManifests('hashbin', async () => ({ ...head, entries: [entry] }))).rejects.toThrow(/expected hashbin/);
    await expect(siteManifests('cronly', async () => ({ ...head, entries: [{ ...entry, id: 'not an id' }] }))).rejects.toThrow(/manifest part 1/);
  });
});
