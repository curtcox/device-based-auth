// The docs examples' CI harness against a running DBA (todo/interactive_docs.md DX3, §7), shared
// by `npm run test:examples` (scripts/run-examples.mjs, a fresh single Worker) and the joined
// stack (scripts/dev-joined.mjs --check, the four real local Workers, for examples that need
// linked sibling accounts).
//
// Each example gets a funded local account and a runner device enrolled with the grants its
// example.json asks for, approved as that account's owner (LocalDev auth, local mode only), the way
// the reader approves the runner on production. Every cell goes through the same priced fetch the
// runner uses (packages/docs-kit/src/runner-core.js) with every dry run auto-confirmed. The run must
// finish; the operations it called must equal its `uses`; what it spent must stay under its
// `cost`; each quote must equal its charge; and its redacted transcript must match
// transcript.json (rewrite them with --write after a deliberate change).
import { writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enrollDevice } from '../docs/samples/device.mjs';
import { createProof, decodeJws, jwkThumbprint } from '../packages/verify/src/index.js';
import { exampleDirs, loadExample, buildSite, loadSiblingManifests } from '../packages/docs-kit/node/index.mjs';
import { runExample } from '../packages/docs-kit/node/harness.mjs';
import { operationMatcher } from '../packages/docs-kit/src/runner-core.js';
import { docsConfig } from './docs-config.mjs';
import { localApi } from './samples-service.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHOWN = { dba: 'https://devicebasedauth.org', hashbin: 'https://hashbin.org', cronly: 'https://cronly.org', subetha: 'https://subetha.us', tally: 'https://tally.devicebasedauth.org' };
const SIBLING_ACCOUNT = /^account:(hashbin|cronly|subetha)$/;
/** The audience a runner credential needs for each site an example calls. */
const AUDIENCE = { dba: 'devicebasedauth.org', hashbin: 'hashbin.org', cronly: 'cronly.org', subetha: 'subetha.us' };

/**
 * Where examples live: DBA's own, and each sibling checkout's docs/examples/ (wave 1 of each
 * site, recorded here on the joined stack, since a sibling example needs DBA for its credential).
 * @param {Record<string, string>} [siblingDirs] site → checkout path (HASHBIN_DIR etc.)
 * @returns {{ site: string, dir: string }[]}
 */
export function exampleRoots(siblingDirs = {}) {
  const roots = [{ site: 'dba', dir: join(ROOT, 'docs/examples') }];
  for (const [site, checkout] of Object.entries(siblingDirs)) if (checkout && existsSync(join(checkout, 'docs/examples'))) roots.push({ site, dir: join(checkout, 'docs/examples') });
  return roots;
}

/** True when an example needs the joined stack: it calls a sibling, or needs a linked sibling account. */
export const needsJoinedStack = example => example.site !== 'dba' || example.meta.sites.some(site => site !== 'dba') || (example.meta.requires || []).some(requirement => SIBLING_ACCOUNT.test(requirement));

/**
 * Replace the values of the keys an example lists in `varies` (balances that depend on what ran
 * before on a shared stack) with "<varies>", and of those it lists in `omits` (parts of a large
 * answer its steps do not read, such as each tool's inputSchema in MCP tools/list) with
 * "<omitted>", before its steps see them, so its recording, its Preview and its output stay the
 * same from run to run and its transcript stays small. Live runs see the real values.
 * @param {Response} response
 * @param {{ varies?: string[], omits?: string[] }} meta the example's example.json
 */
async function fixRecorded(response, { varies = [], omits = [] }) {
  const placeholders = { ...Object.fromEntries(varies.map(key => [key, '<varies>'])), ...Object.fromEntries(omits.map(key => [key, '<omitted>'])) };
  if (!Object.keys(placeholders).length || !/json/.test(response.headers.get('Content-Type') || '')) return response;
  const walk = value => Array.isArray(value) ? value.map(walk)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, Object.hasOwn(placeholders, key) && inner !== null ? placeholders[key] : walk(inner)])) : value;
  const body = walk(await response.json());
  const headers = new Headers(response.headers); headers.delete('Content-Length'); headers.delete('Content-Encoding');
  return new Response(JSON.stringify(body), { status: response.status, headers });
}

/**
 * Run the selected examples and check (or write) their transcripts.
 * @param {object} options
 * @param {Record<string, string>} options.sites site key → local origin (dba, and the siblings on the joined stack)
 * @param {(example: object) => boolean} options.select which examples to run
 * @param {(example: object) => string} options.ownerFor the LocalDev owner for an example
 * @param {(owner: string) => Promise<void>} [options.prepare] run once per owner before its examples
 * @param {boolean} [options.write]
 * @param {{ site: string, dir: string }[]} [options.roots] where to find examples (default: DBA's own)
 * @param {Record<string, string>} [options.literals] texts of this run → what transcripts record for them
 * @returns {Promise<string[]>} problems
 */
export async function runExamples({ sites, select, ownerFor, prepare, write = false, roots = exampleRoots(), literals = {} }) {
  const origin = sites.dba;
  const api = localApi(origin);
  const config = docsConfig();
  // DBA's operations, and the siblings' from their committed manifests, each at its local origin.
  const siblingOperations = (config.siblingManifests || loadSiblingManifests(join(ROOT, 'docs/sibling-manifests'))).flatMap(part => part.entries || [])
    .filter(entry => entry.kind === 'operation' && sites[entry.site]).map(entry => ({ id: entry.id, method: entry.method, path: entry.path, billable: entry.billable, origin: sites[entry.site] }));
  const operations = [...buildSite(config).entries.filter(entry => entry.kind === 'operation').map(entry => ({ id: entry.id, method: entry.method, path: entry.path, billable: entry.billable, origin })), ...siblingOperations];
  const operationFor = operationMatcher(operations);
  const failures = []; const prepared = new Set();
  const all = roots.flatMap(root => exampleDirs(root.dir).map(dir => ({ dir, site: root.site })));
  for (const { dir, site } of all) {
    const example = { ...loadExample(dir, site), site };
    if (!select(example)) continue;
    const owner = ownerFor(example);
    if (!prepared.has(owner)) { prepared.add(owner); await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1_000_000 }, owner); await prepare?.(owner); }
    const enrolled = await enrollDevice({
      origin, aud: [...new Set(['devicebasedauth.org', AUDIENCE[site], ...example.meta.sites.map(name => AUDIENCE[name])].filter(Boolean))], grants: example.meta.grants || [{ actions: ['dba:credentials:read'] }], name: `${AUDIENCE[site]} docs runner`,
      onApprovalUrl: url => api('POST', '/api/v1/enrollments/approve', { request: new URL(url).hash.slice(1) }, owner), waitSeconds: 60
    });
    const device = { ...enrolled, payload: decodeJws(enrolled.credential).payload, thumbprint: await jwkThumbprint(enrolled.publicJwk) };
    const { transcript, problems, spent } = await runExample(example, {
      dir, sites, shownSites: SHOWN, origins: Object.values(sites), operationFor,
      // As the runner's trusted frame does: a step that renews the runner's credential leaves
      // the runner holding the new version.
      send: async request => {
        const response = await fixRecorded(await fetch(request), example.meta);
        if (response.status === 200 && request.method === 'POST' && new URL(request.url).pathname === `/api/v1/credentials/${device.payload.cid}/renew`) {
          const body = await response.clone().json();
          if (body.credential && !body.rotated) device.credential = body.credential;
        }
        return response;
      },
      authorize: async (method, url, { nonce } = {}) => ({ Authorization: `DBA ${device.credential}`, DPoP: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method, url, credential: device.credential, nonce }) }),
      dba: { thumbprint: device.thumbprint, publicJwk: device.publicJwk, credential: device.credential, payload: device.payload },
      literals: { ...literals, [owner]: 'acct_EXAMPLE0001' },
      // The owner submits the dashboard form; here CI makes the same call (LocalDev, local mode only).
      completeHandoff: async ({ method, path, body }) => {
        const response = await fetch(`${origin}${path}`, { method, headers: { Authorization: `LocalDev ${owner}`, 'Content-Type': 'application/json' }, body: body === null ? undefined : JSON.stringify(body) });
        if (!response.ok) console.error(`  handoff ${method} ${path}: ${await response.text()}`);
        return { status: response.status };
      }
    });
    const path = join(dir, 'transcript.json');
    const text = `${JSON.stringify(transcript, null, 1)}\n`;
    if (write) await writeFile(path, text);
    else if (!existsSync(path)) problems.push(`${example.slug}: transcript.json is missing (run it with --write)`);
    else {
      const recorded = (await readFile(path, 'utf8')).split('\n'); const now = text.split('\n');
      const at = now.findIndex((line, index) => line !== recorded[index]);
      if (at >= 0 || recorded.length !== now.length) problems.push(`${example.slug}: transcript.json is out of date (run it with --write); first difference at line ${at + 1}:\n    recorded: ${recorded[at] ?? '(end)'}\n    this run: ${now[at] ?? '(end)'}`);
    }
    if (problems.length) { failures.push(...problems); console.log(`FAIL ${example.slug}\n  ${problems.join('\n  ')}`); }
    else console.log(`ok   ${example.slug} (${transcript.calls.length} calls, ${spent} µ$)`);
  }
  return failures;
}
