import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { buildPlugins, readPluginSource, POWER_PLATFORM_SERVERS } from './plugin-builds.mjs';
import { pluginArchives, zipFiles } from './plugin-archives.mjs';

// Inspect local entries independently of the writer's central-directory construction.
function unzip(bytes) {
  const files = {}; let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const nameSize = bytes.readUInt16LE(offset + 26); const extraSize = bytes.readUInt16LE(offset + 28);
    const size = bytes.readUInt32LE(offset + 18); const start = offset + 30 + nameSize + extraSize;
    const path = bytes.subarray(offset + 30, offset + 30 + nameSize).toString();
    expect(Object.hasOwn(files, path)).toBe(false);
    files[path] = inflateRawSync(bytes.subarray(start, start + size));
    expect(files[path].length).toBe(bytes.readUInt32LE(offset + 22));
    offset = start + size;
  }
  const end = bytes.subarray(-22);
  expect(end.readUInt32LE(0)).toBe(0x06054b50);
  expect(end.readUInt16LE(10)).toBe(Object.keys(files).length);
  expect(end.readUInt32LE(16)).toBe(offset);
  expect(offset + end.readUInt32LE(12) + 22).toBe(bytes.length);
  return files;
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

describe('plugin review archives (B17 VX8)', () => {
  it('round-trips every generated file, including dotfiles, icons and Microsoft skills, at the archive root', () => {
    const source = readPluginSource(); const built = buildPlugins(source);
    const { archives, manifest } = pluginArchives(source);
    expect(manifest.packages.map(p => p.host)).toEqual(['claude', 'openai', 'microsoft', 'google', 'mcpb', ...POWER_PLATFORM_SERVERS.map(s => `power-platform/${s.key}`)]);
    const mcpbPkg = manifest.packages.find(p => p.host === 'mcpb');
    expect(mcpbPkg.file).toMatch(/\.mcpb$/);
    expect(Object.keys(unzip(archives[mcpbPkg.file]))).toEqual(['README.md', 'icon.png', 'manifest.json', 'server/index.mjs']);
    for (const pkg of manifest.packages) {
      const bytes = archives[pkg.file]; const files = unzip(bytes);
      const expected = Object.fromEntries(Object.entries(built).filter(([p]) => p.startsWith(`${pkg.host}/`)).map(([p, value]) => [p.slice(pkg.host.length + 1), Buffer.from(value)]));
      expect(files).toEqual(expected);
      expect(pkg.sha256).toBe(hash(bytes)); expect(pkg.bytes).toBe(bytes.length);
      expect(pkg.files).toEqual(Object.entries(files).map(([path, data]) => ({ path, bytes: data.length, sha256: hash(data) })));
    }
    expect(Object.keys(unzip(archives[manifest.packages[0].file]))).toContain('.mcp.json');
    expect(manifest.purpose).toBe('review');
    expect(manifest.microsoft_oauth_configured).toBe(false);
    expect(manifest.pending_checks).toHaveLength(3);
  });

  it('reproduces bytes regardless of input order and preserves UTF-8 and binary content', () => {
    const files = { 'skills/café/SKILL.md': 'non-ASCII content: ✓', '.mcp.json': '{}', 'icon.png': Buffer.from([0, 255, 1]) };
    const first = zipFiles(files);
    expect(zipFiles(Object.fromEntries(Object.entries(files).reverse()))).toEqual(first);
    expect(unzip(first)).toEqual(Object.fromEntries(Object.entries(files).map(([p, value]) => [p, Buffer.from(value)])));
    expect(first.readUInt16LE(10)).toBe(0);
    expect(first.readUInt16LE(12)).toBe(33);
    const source = readPluginSource();
    expect(pluginArchives(source)).toEqual(pluginArchives(source));
  });

  it('refuses traversal, ambiguous names and invalid archive filenames', () => {
    for (const path of ['', '../secret', '/absolute', 'x/../secret', 'x/./y', 'x//y', 'x\\y', 'x\u0000y', 'x\ny']) expect(() => zipFiles({ [path]: 'data' })).toThrow('Unsafe archive path');
    expect(() => zipFiles({})).toThrow('ZIP needs');
    const source = readPluginSource();
    for (const patch of [{ name: '../escape' }, { version: '../../escape' }]) expect(() => pluginArchives({ ...source, plugin: { ...source.plugin, ...patch } })).toThrow('Invalid plugin name or version');
  });
});
