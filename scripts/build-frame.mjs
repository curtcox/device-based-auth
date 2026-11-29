// Releases the embeddable frame (spec/frame.md): bundles packages/browser-sdk/frame/main.js with
// the browser SDK into frontend/frame/v<release>/frame.js beside its page, style and the forget
// confirmation, and publishes their SHA-384 hashes in frontend/frame/integrity.json. Releases are
// immutable: release 1.0 is /frame/v1/, later fixes /frame/v1.1/, … (bump RELEASE in main.js).
// Without --release it only reports whether the frame's sources changed since their release.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const SOURCE_DIR = 'packages/browser-sdk/frame';
export const COPIED = ['index.html', 'forget.html', 'forget.js', 'style.css'];
const OWN_SOURCES = ['../app-manifest.js', 'main.js', 'session.js', 'policy.js', 'store.js', 'panel.js', 'origins.js', ...COPIED];

export const sha384 = bytes => `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
export const releaseOf = () => readFileSync(`${SOURCE_DIR}/main.js`, 'utf8').match(/export const RELEASE = '(\d+\.\d+)'/)[1];
export const dirFor = release => `v${release.endsWith('.0') ? release.slice(0, -2) : release}`;
/** One hash over the frame's own sources (not the SDK it bundles), recorded at release. */
export const sourceFingerprint = () => sha384(OWN_SOURCES.map(name => `${name}\n${readFileSync(`${SOURCE_DIR}/${name}`, 'utf8')}`).join('\n'));

async function bundle(release) {
  const result = await build({ entryPoints: [`${SOURCE_DIR}/main.js`], bundle: true, format: 'esm', target: 'es2022', write: false, legalComments: 'none', banner: { js: `// devicebasedauth.org embeddable frame ${release} (protocol v1). Built by scripts/build-frame.mjs from packages/browser-sdk and packages/verify. MIT.` } });
  return { 'frame.js': result.outputFiles[0].text, ...Object.fromEntries(COPIED.map(name => [name, readFileSync(`${SOURCE_DIR}/${name}`, 'utf8')])) };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const release = releaseOf(); const dir = `frontend/frame/${dirFor(release)}`;
  const recorded = existsSync(`${SOURCE_DIR}/release.json`) ? JSON.parse(readFileSync(`${SOURCE_DIR}/release.json`, 'utf8')) : {};
  if (!process.argv.includes('--release')) {
    const same = recorded.release === release && recorded.source === sourceFingerprint();
    console.log(same ? `frame ${release} is released in ${dir}` : `frame sources changed since release ${recorded.release ?? '(none)'}: bump RELEASE in ${SOURCE_DIR}/main.js and run node scripts/build-frame.mjs --release`);
    process.exit(same ? 0 : 1);
  }
  const files = await bundle(release);
  for (const [name, text] of Object.entries(files)) {
    if (existsSync(`${dir}/${name}`) && readFileSync(`${dir}/${name}`, 'utf8') !== text) throw new Error(`${dir} is immutable; bump RELEASE in ${SOURCE_DIR}/main.js`);
  }
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(`${dir}/${name}`, text);
  const integrity = existsSync('frontend/frame/integrity.json') ? JSON.parse(readFileSync('frontend/frame/integrity.json', 'utf8')) : {};
  integrity[dirFor(release)] = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, sha384(text)]));
  writeFileSync('frontend/frame/integrity.json', JSON.stringify(integrity, null, 2) + '\n');
  writeFileSync(`${SOURCE_DIR}/release.json`, JSON.stringify({ release, source: sourceFingerprint() }, null, 2) + '\n');
  console.log(`released frame ${release} in ${dir} (frame.js ${files['frame.js'].length} bytes)`);
}
