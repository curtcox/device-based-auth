// Finds the ids of every Durable Object namespace the Worker owns, for the cost monitor
// (COST_SAFETY_DO_NAMESPACES, src/services/cost-monitor.js). The list used to be copied by hand
// after the first deploy, so classes added later (RosterDO, ProviderDO) were never counted.
import { readFileSync } from 'node:fs';

const PER_PAGE = 100;

/** The Worker's name and the Durable Object classes it binds, from wrangler.toml's text. */
export function declaredClasses(toml) {
  const worker = /^name = "([^"]+)"/m.exec(toml)?.[1];
  const classes = [...toml.matchAll(/^class_name = "([^"]+)"/gm)].map(m => m[1]);
  if (!worker || !classes.length) throw new Error('wrangler.toml names no Worker or no Durable Object classes');
  return { worker, classes: [...new Set(classes)] };
}

/** Every Durable Object namespace in the Cloudflare account: [{ id, script, class }]. */
export async function listNamespaces({ accountId, token, fetcher = fetch }) {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/durable_objects/namespaces?page=${page}&per_page=${PER_PAGE}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.success || !Array.isArray(body.result)) throw new Error(`Cloudflare did not list Durable Object namespaces (HTTP ${response.status})`);
    all.push(...body.result);
    const total = body.result_info?.total_count;
    if (!body.result.length || (Number.isFinite(total) ? all.length >= total : body.result.length < PER_PAGE)) return all;
  }
  throw new Error('Cloudflare listed too many pages of Durable Object namespaces');
}

/**
 * The comma-separated ids for every class wrangler.toml binds. Throws when any is missing: a
 * partial list would make the monitor undercount without saying so.
 */
export async function resolveNamespaces({ toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'), ...cloudflare }) {
  const { worker, classes } = declaredClasses(toml);
  const namespaces = await listNamespaces(cloudflare);
  const ids = classes.map(name => namespaces.find(n => n.script === worker && n.class === name)?.id);
  const missing = classes.filter((_, i) => !ids[i]);
  if (missing.length) throw new Error(`${worker} has no Durable Object namespace for ${missing.join(', ')}`);
  return ids.join(',');
}
