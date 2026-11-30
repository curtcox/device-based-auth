// Writes the four plugin builds to packages/plugin/dist/ from packages/plugin/ (see
// scripts/plugin-builds.mjs). Run by `npm run docs:generate`; files no build produces are removed.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildPlugins, readPluginSource, PLUGIN_DIST } from './plugin-builds.mjs';

rmSync(PLUGIN_DIST, { recursive: true, force: true });
const out = buildPlugins(readPluginSource());
for (const [path, content] of Object.entries(out)) {
  mkdirSync(dirname(`${PLUGIN_DIST}/${path}`), { recursive: true });
  writeFileSync(`${PLUGIN_DIST}/${path}`, content);
}
console.log(`wrote ${Object.keys(out).length} files to ${PLUGIN_DIST}/`);
