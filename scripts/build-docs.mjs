// Builds devicebasedauth.org's docs with the docs kit (todo/interactive_docs.md): the generated
// API reference, concept and example pages, /docs/manifest.json (dba-docs/1) and
// /docs/search-index.json, then copies the kit's browser modules to frontend/docs-kit/.
// `--check` writes nothing and fails on drift or broken links (scripts/build-docs.test.js runs it).
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildSite, driftProblems } from '../packages/docs-kit/node/index.mjs';
import { kitFiles } from '../packages/docs-kit/node/release.mjs';
import { runnerSite } from '../packages/docs-kit/node/runner-site.mjs';
import { docsConfig, runnerSiteOptions } from './docs-config.mjs';

const check = process.argv.includes('--check');
const config = docsConfig();
const { files, problems } = buildSite(config);
for (const [path, content] of kitFiles(config.root)) files.set(path, content);
// The runner's own site (served from its own domain by wrangler.runner.toml).
for (const [path, content] of runnerSite(runnerSiteOptions())) files.set(`runner-site/${path}`, content);
if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`${problems.length} docs problem(s)`);
  process.exit(1);
}
if (check) {
  const drift = driftProblems(config, files);
  if (drift.length) { console.error(drift.join('\n')); process.exit(1); }
  console.log(`docs up to date (${files.size} files)`);
} else {
  for (const path of driftProblems(config, files).filter(problem => problem.endsWith('delete it')).map(problem => problem.split(' ')[0])) rmSync(join(config.root, path));
  for (const [path, content] of files) {
    mkdirSync(dirname(join(config.root, path)), { recursive: true });
    writeFileSync(join(config.root, path), content);
  }
  console.log(`wrote ${files.size} docs files`);
}
