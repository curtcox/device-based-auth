/**
 * The Worker's settings by name: what src/ reads, what a deploy pushes and what the docs name are the
 * same. A misspelt or GitHub-side name (DBA_WORKLOAD_KEYS for WORKLOAD_KEYS) reads as "not configured"
 * for ever, and no test that sets the same wrong name notices.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const all = (text, pattern) => new Set([...text.matchAll(pattern)].map(m => m[1]));
const without = (a, ...sets) => [...a].filter(name => !sets.some(set => set.has(name))).sort();

const source = execFileSync('git', ['ls-files', 'src/*.js'], { encoding: 'utf8' }).trim().split('\n')
  .filter(f => !/\.test\.js$|^src\/vendor\/|tpm-ek-anchors/.test(f)).map(read).join('\n');
/** env.NAME, and names given as text to what looks them up (audiences, sealing keys). */
const used = new Set([
  ...all(source, /\benv\??\.([A-Z][A-Z0-9_]+)\b/g),
  ...all(source, /'([A-Z][A-Z0-9_]*_(?:AUDIENCES|SEALING_KEYS))'/g)
]);
const TEST_HOOK = /_FETCH$|_TEST_ROOT$|^CLERK_VERIFY_TOKEN$/;

const wrangler = read('wrangler.toml');
const configured = new Set([...all(wrangler, /^([A-Z][A-Z0-9_]+) *=/gm), ...all(wrangler, /^(?:binding|name) *= *"([A-Z][A-Z0-9_]+)"/gm)]);
const deployment = read('docs/ops/deployment.md');
/** The Worker's column of the GitHub table. */
const pushedDocs = new Set(deployment.split('\n').filter(l => /^\| [SV] /.test(l)).flatMap(l => [...all(l.split('|')[2].replace(/\(.*$/, ''), /`([A-Z][A-Z0-9_]+)`/g)]));
const vendorDocs = new Set(read('docs/ops/vendor-settings.md').split('\n').filter(l => l.startsWith('| `')).flatMap(l => [...all(l.split('|')[1], /`([A-Z][A-Z0-9_]+)`/g)]));
/** Named in the prose of a page about deploying, hosting or running it locally. */
const elsewhere = all([deployment, read('docs/ops/self-hosting.md'), read('docs/ops/joined-local.md')].join('\n'), /(?<![SV] )`?\b([A-Z][A-Z0-9_]{4,})\b/g);
const pushed = all(read('scripts/push-worker-secrets.mjs').split('\n').find(l => l.startsWith('const names')), /'([A-Z][A-Z0-9_]+)'/g);
const workflow = all(read('.github/workflows/deploy.yml'), /^ {10}([A-Z][A-Z0-9_]+): \$\{\{ (?:secrets|vars)\./gm);

describe('Worker settings', () => {
  it('reads none under the name GitHub keeps it by', () => {
    const github = without(all(read('.github/workflows/deploy.yml'), /\b(?:secrets|vars)\.([A-Z][A-Z0-9_]+)/g), workflow);
    expect(github.filter(name => used.has(name))).toEqual([]);
  });

  it('documents every setting that the code reads', () => {
    expect(without([...used].filter(name => !TEST_HOOK.test(name)), configured, pushedDocs, vendorDocs, elsewhere)).toEqual([]);
  });

  it('documents and pushes none that nothing reads', () => {
    expect(without(vendorDocs, used)).toEqual([]);
    expect(without(pushed, used)).toEqual([]);
  });

  it('pushes what the deploy workflow maps, and the docs say the same', () => {
    const byVariable = new Set(['CLOUDFLARE_API_TOKEN', 'PROBLEM_REPORTS']);
    expect(without(workflow, pushed, byVariable)).toEqual([]);
    expect(without(pushed, workflow)).toEqual([]);
    expect(without(pushed, pushedDocs)).toEqual([]);
    expect(without(pushedDocs, workflow)).toEqual([]);
  });
});
