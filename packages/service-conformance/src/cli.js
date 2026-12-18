#!/usr/bin/env node
// Run the service conformance suite against a running service (spec/service-conformance.md §4):
//
//   node packages/service-conformance/src/cli.js --origin http://localhost:8787
//     [--adapter ./my-adapter.mjs] [--only rest.money] [--browser] [--json]
//
// --adapter names a module whose default export (or `adapter`) has owner() and fund(); the default
// is local mode's LocalDev sessions and dev deposits. --browser runs the frame protocol cases in
// Chromium (needs Playwright). Exits 1 when a case fails.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runConformance, localDevAdapter } from './index.js';

const REFERENCE = new URL('../../../frontend/openapi.json', import.meta.url);
const FRAME_RELEASES = new URL('../../../frontend/frame/integrity.json', import.meta.url);

/** Parse --name value and --flag arguments. */
export function parseArgs(argv) {
  const options = { only: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--origin') options.origin = argv[++i];
    else if (arg === '--adapter') options.adapter = argv[++i];
    else if (arg === '--only') options.only.push(argv[++i]);
    else if (arg === '--browser') options.browser = true;
    else if (arg === '--json') options.json = true;
    else throw new Error(`Unknown argument ${arg}`);
  }
  if (!options.origin) throw new Error('--origin is required');
  return options;
}

/** Launch Chromium for the frame cases, mapping app.test to loopback (frame.protocol.origins). */
export async function launchBrowser() {
  const { chromium } = await import('@playwright/test');
  return chromium.launch({ args: ['--host-resolver-rules=MAP app.test 127.0.0.1'], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) });
}

/**
 * Run with parsed options; returns the results.
 * @param {ReturnType<typeof parseArgs>} options
 */
export async function main(options) {
  const adapter = options.adapter ? await import(pathToFileURL(resolve(options.adapter)).href).then(module => module.adapter || module.default) : localDevAdapter();
  const browser = options.browser ? await launchBrowser() : undefined;
  try {
    return await runConformance({
      origin: options.origin, adapter, browser,
      reference: JSON.parse(readFileSync(REFERENCE, 'utf8')),
      frameReleases: JSON.parse(readFileSync(FRAME_RELEASES, 'utf8')),
      select: id => !options.only.length || options.only.some(prefix => id === prefix || id.startsWith(`${prefix}.`)),
      onResult: result => {
        if (options.json) return;
        const mark = result.skipped ? 'skip' : result.ok ? 'ok  ' : 'FAIL';
        console.log(`${mark} ${result.id} (${result.ms} ms)${result.skipped ? `: ${result.skipped}` : ''}`);
        if (!result.ok) console.log(`     ${result.message.split('\n').join('\n     ')}\n     spec: ${result.spec}`);
      }
    });
  } finally { await browser?.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  let options;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(2); }
  const results = await main(options);
  if (options.json) console.log(JSON.stringify(results, null, 1));
  const failed = results.filter(result => !result.ok);
  if (!options.json) console.log(`${results.length - failed.length} of ${results.length} passed${results.some(r => r.skipped) ? ` (${results.filter(r => r.skipped).length} skipped)` : ''}`);
  process.exitCode = failed.length ? 1 : 0;
}
