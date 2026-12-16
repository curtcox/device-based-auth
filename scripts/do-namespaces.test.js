import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { declaredClasses, resolveNamespaces } from './do-namespaces.mjs';

const toml = readFileSync('wrangler.toml', 'utf8');
const { worker, classes } = declaredClasses(toml);
const owned = classes.map((name, i) => ({ id: `id${i}`, script: worker, class: name }));

/** Cloudflare's paged list, `size` rows a page. */
const cloudflare = (rows, size = 100) => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    const page = Number(new URL(url).searchParams.get('page'));
    return Response.json({ success: true, result: rows.slice((page - 1) * size, page * size), result_info: { total_count: rows.length } });
  };
  return { calls, options: { accountId: 'acc', token: 'tok', fetcher } };
};

it('reads every class the Worker has ever migrated in, so none goes uncounted', () => {
  const migrated = [...toml.matchAll(/^new_sqlite_classes = (\[.*\])/gm)].flatMap(m => JSON.parse(m[1]));
  expect([...classes].sort()).toEqual(migrated.sort());
  expect(classes).toEqual(expect.arrayContaining(['RosterDO', 'ProviderDO']));
});

it('finds each class across pages and ignores other Workers in the account', async () => {
  const others = classes.map(name => ({ id: `other-${name}`, script: 'cronly-worker-prod', class: name }));
  const { calls, options } = cloudflare([...others, ...owned], 4);
  expect(await resolveNamespaces({ toml, ...options })).toBe(owned.map(n => n.id).join(','));
  expect(calls.length).toBe(Math.ceil(classes.length * 2 / 4));
  expect(calls[0].init.headers.Authorization).toBe('Bearer tok');
});

it('fails rather than return a partial list or trust an error', async () => {
  await expect(resolveNamespaces({ toml, ...cloudflare(owned.slice(1)).options })).rejects.toThrow(classes[0]);
  const refused = { accountId: 'acc', token: 'tok', fetcher: async () => Response.json({ success: false, result: null }, { status: 403 }) };
  await expect(resolveNamespaces({ toml, ...refused })).rejects.toThrow('HTTP 403');
});
