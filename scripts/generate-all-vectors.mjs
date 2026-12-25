#!/usr/bin/env node
/**
 * `npm run vectors:generate`: run every generator of spec/vectors/, so none is left out of the
 * command. Signed vectors are frozen; `-- --resign` rewrites them.
 */
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
// The others sign with the keys the first writes, and response routes are added to the file of net vectors.
const FIRST = ['generate-vectors.mjs', 'generate-net-vectors.mjs'];
const rest = readdirSync(here).filter(f => /^generate-.+-vectors\.mjs$/.test(f) && f !== 'generate-all-vectors.mjs' && !FIRST.includes(f)).sort();
for (const generator of [...FIRST, ...rest]) execFileSync(process.execPath, [here + generator, ...process.argv.slice(2)], { stdio: 'inherit' });
