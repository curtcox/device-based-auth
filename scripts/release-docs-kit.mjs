// Releases the docs kit's browser modules (todo/interactive_docs.md §8, DX6) to an immutable
// frontend/docs-kit/v<KIT_VERSION>/ with an integrity list, and pins that list's hash in
// frontend/docs-kit/releases.json. The sibling sites vendor a release with sync-docs-kit.mjs.
// Bump KIT_VERSION in packages/docs-kit/node/build.mjs first: a release never changes, and a test
// fails when the kit's sources differ from the release of the current version.
//   node scripts/release-docs-kit.mjs
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KIT_VERSION } from '../packages/docs-kit/node/build.mjs';
import { releaseFiles, integrity, released, sri, RELEASES_FORMAT } from '../packages/docs-kit/node/release.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIR = 'frontend/docs-kit';
if (released(ROOT, KIT_VERSION, DIR)) {
  console.error(`${DIR}/v${KIT_VERSION} already exists and never changes; bump KIT_VERSION in packages/docs-kit/node/build.mjs`);
  process.exit(1);
}
const files = releaseFiles();
const out = join(ROOT, DIR, `v${KIT_VERSION}`);
mkdirSync(out, { recursive: true });
for (const [name, content] of files) { mkdirSync(dirname(join(out, name)), { recursive: true }); writeFileSync(join(out, name), content); }
const list = `${JSON.stringify(integrity(files, KIT_VERSION), null, 1)}\n`;
writeFileSync(join(out, 'integrity.json'), list);
const releasesPath = join(ROOT, DIR, 'releases.json');
const releases = existsSync(releasesPath) ? JSON.parse(readFileSync(releasesPath, 'utf8')) : { format: RELEASES_FORMAT, releases: {} };
releases.releases[`v${KIT_VERSION}`] = sri(list);
writeFileSync(releasesPath, `${JSON.stringify(releases, null, 1)}\n`);
console.log(`released ${DIR}/v${KIT_VERSION} (${files.size} files)`);
