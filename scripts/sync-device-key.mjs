// Copies packages/device-key/device-key.js beside each client that ships it on its own: the
// Chrome extension (it loads only files in its folder), the Office add-in and the SPFx web parts.
// scripts/sync-device-key.test.js fails on drift; `--check` only reports it.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

export const SOURCE = 'packages/device-key/device-key.js';
export const COPIES = ['packages/chrome-extension/device-key.js', 'packages/office-addin/device-key.js', 'packages/spfx/device-key.js'];

/** The text each copy should hold. */
export function copyText(root = '.') {
  return `// Generated from ${SOURCE} by scripts/sync-device-key.mjs. Do not edit.\n${readFileSync(`${root}/${SOURCE}`, 'utf8')}`;
}

/** The copies that are missing or differ from the source. */
export function staleCopies(root = '.') {
  const text = copyText(root);
  return COPIES.filter(path => !existsSync(`${root}/${path}`) || readFileSync(`${root}/${path}`, 'utf8') !== text);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--check')) {
    const stale = staleCopies();
    if (stale.length) { console.error(`stale: ${stale.join(', ')} (run node scripts/sync-device-key.mjs)`); process.exit(1); }
  } else {
    for (const path of COPIES) writeFileSync(path, copyText());
    console.log(`synced ${COPIES.length} copies of ${SOURCE}`);
  }
}
