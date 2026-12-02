// Review artifacts stay under the ignored build-reports/ directory. Nothing is published.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readPluginSource } from './plugin-builds.mjs';
import { pluginArchives } from './plugin-archives.mjs';
import { pluginReview } from './plugin-review.mjs';

if (process.argv.length > 2) throw new Error('Usage: npm run package:plugins');
const source = readPluginSource();
const { archives, manifest } = pluginArchives(source);
const { snapshot, template } = pluginReview(source.plugin);
manifest.review_files = Object.entries(snapshot).map(([path, value]) => ({ path, bytes: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') }));
manifest.results_template = 'results.json';
const output = resolve('build-reports/plugins', manifest.version);
mkdirSync(output, { recursive: true });
for (const [name, bytes] of Object.entries({ ...archives, ...snapshot, ...template })) writeFileSync(`${output}/${name}`, bytes);
writeFileSync(`${output}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${manifest.packages.length} review archives, checksums, test cases and evidence template to ${output}`);
console.log('Pending: live host checks, vendor registrations and Microsoft authenticated package validation.');
if (!manifest.microsoft_oauth_configured) console.log('Microsoft OAuth reference is still a placeholder; register it before signing in.');
