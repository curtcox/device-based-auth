// B17 VX8: archives contain only the generator's outputs, never a checkout's extra files.
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { buildPlugins, POWER_PLATFORM_SERVERS } from './plugin-builds.mjs';

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = bytes => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** ZIP32 with sorted UTF-8 paths, fixed 1980-01-01 dates and regular-file permissions. */
export function zipFiles(files) {
  const local = []; const central = []; let offset = 0;
  const entries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (!entries.length || entries.length >= 65535) throw new Error('ZIP needs 1–65534 files');
  for (const [path, value] of entries) {
    if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').some(p => !p || p === '.' || p === '..') || [...path].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) throw new Error(`Unsafe archive path: ${path}`);
    const name = Buffer.from(path); const data = Buffer.from(value); const compressed = deflateRawSync(data, { level: 9 });
    if (name.length > 65535 || data.length >= 0xffffffff || offset + compressed.length >= 0xffffffff) throw new Error('ZIP32 size limit exceeded');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(0x0314, 4);
    header.copy(directory, 6, 4, 30);
    directory.writeUInt32LE((0o100644 << 16) >>> 0, 38); directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22);
  if (offset + directory.length >= 0xffffffff) throw new Error('ZIP32 size limit exceeded');
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

/** Build per-host review archives and a checksum inventory from the shared plugin source. */
export function pluginArchives(source) {
  const { name, version } = source.plugin;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid plugin name or version');
  const built = buildPlugins(source);
  const roots = ['claude', 'openai', 'microsoft', 'google', 'mcpb', ...POWER_PLATFORM_SERVERS.map(s => `power-platform/${s.key}`)];
  const archives = {}; const packages = [];
  for (const root of roots) {
    const files = Object.fromEntries(Object.entries(built).filter(([path]) => path.startsWith(`${root}/`)).map(([path, bytes]) => [path.slice(root.length + 1), bytes]));
    const filename = root === 'mcpb' ? `${name}-${version}.mcpb` : `${name}-${version}-${root.replaceAll('/', '-')}.zip`;
    const archive = zipFiles(files);
    archives[filename] = archive;
    packages.push({ host: root, file: filename, bytes: archive.length, sha256: sha256(archive),
      files: Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, value]) => ({ path, bytes: Buffer.byteLength(value), sha256: sha256(value) })) });
  }
  const manifest = { format: 'dba-plugin-review/1', name, version, purpose: 'review',
    pending_checks: ['Live OAuth and tool calls in each host', 'Vendor registrations and directory approval', 'Microsoft authenticated package rules and test cases'],
    microsoft_oauth_configured: source.plugin.microsoft.oauth_reference_id !== 'DEVICEBASEDAUTH_OAUTH_REGISTRATION_ID', packages };
  return { archives, manifest };
}
