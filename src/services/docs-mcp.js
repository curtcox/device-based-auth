/**
 * The docs for agents (todo/interactive_docs.md DX10): the `docs_search` MCP tool and the docs'
 * examples as MCP prompts, both answered from the static files the docs build publishes
 * (/docs/search-index*.json, /docs/manifest*.json, /docs/examples/<slug>.json) through the assets
 * binding: free, like the files themselves, and the same ranking as the docs' search box.
 */
import { prepare, search } from '../../packages/docs-kit/src/search.js';
import { assert } from '../utils/errors.js';

const MAX_LIMIT = 25;
let cached = null; // { key, corpus, synonyms, origin } for this isolate and deploy

/** Read one static docs file through the assets binding. */
async function asset(env, path) {
  assert(env.ASSETS, 'docs_unavailable', 'The docs files are not served here', 503);
  const response = await env.ASSETS.fetch(new Request(new URL(path, env.APP_ORIGIN || 'https://devicebasedauth.org')));
  assert(response.ok, 'docs_unavailable', `${path} is not available (${response.status})`, 503);
  return response.json();
}

async function corpusFor(env) {
  const key = env.GIT_SHA || 'local';
  if (cached?.key === key) return cached;
  const head = await asset(env, '/docs/search-index.json');
  const parts = head.shards ? await Promise.all(head.shards.map(path => asset(env, path))) : [head];
  cached = { key, corpus: prepare(parts.flatMap(part => part.records || [])), synonyms: head.synonyms || {}, origin: head.origin };
  return cached;
}

/**
 * Search devicebasedauth.org's docs: concepts, API operations, error codes, prices, MCP tools, CLI
 * commands, vendors, guides and examples.
 * @param {object} env
 * @param {{ query: string, kind?: string, limit?: number }} args
 */
export async function docsSearch(env, { query, kind, limit = 10 }) {
  assert(typeof query === 'string' && query.trim() && query.length <= 200, 'invalid_arguments', 'query is 1–200 characters');
  assert(kind === undefined || /^[a-z]{1,20}$/.test(kind), 'invalid_arguments', 'kind is an entry kind such as operation, concept, error or example');
  const count = Math.min(MAX_LIMIT, Math.max(1, Number.isInteger(limit) ? limit : 10));
  const { corpus, synonyms, origin } = await corpusFor(env);
  const found = search(corpus, query, { synonyms, limit: count, filter: kind ? record => record.kind === kind : undefined });
  return {
    query,
    results: found.map(({ record }) => ({ id: record.id, kind: record.kind, title: record.title, summary: record.summary || '', url: /^https:/.test(record.url) ? record.url : `${origin}${record.url}` }))
  };
}

const promptName = id => `example_${id.split('/')[1].replace(/-/g, '_')}`;

/** The examples, from the example shard of the manifest. */
async function examples(env) {
  const head = await asset(env, '/docs/manifest.json');
  const shards = (head.shards || []).filter(path => path.includes('example'));
  const parts = shards.length ? await Promise.all(shards.map(path => asset(env, path))) : [head];
  return { origin: head.origin, entries: parts.flatMap(part => part.entries || []).filter(entry => entry.kind === 'example') };
}

/** prompts/list: one prompt per docs example. */
export async function listPrompts(env) {
  const { entries } = await examples(env);
  return entries.map(entry => ({ name: promptName(entry.id), title: entry.title, description: `Docs example ${entry.id}: ${entry.summary || entry.title}` }));
}

/**
 * prompts/get: the example's steps and how to run it, as one user message.
 * @param {object} env
 * @param {string} name a name from listPrompts
 */
export async function getPrompt(env, name) {
  assert(typeof name === 'string' && /^example_[a-z0-9_]{1,64}$/.test(name), 'invalid_arguments', 'Unknown prompt');
  const { origin, entries } = await examples(env);
  const entry = entries.find(item => promptName(item.id) === name);
  assert(entry, 'invalid_arguments', 'Unknown prompt');
  const bundle = await asset(env, `/docs/examples/${entry.id.split('/')[1]}.json`);
  const page = /^https:/.test(entry.url) ? entry.url : `${origin}${entry.url}`;
  const actions = [...new Set((bundle.grants || []).flatMap(grant => grant.actions || []))];
  const text = [
    `Walk me through the devicebasedauth.org docs example "${bundle.title}" (${bundle.id}).`,
    bundle.summary,
    `It calls ${bundle.uses.filter(id => id.includes(':op/')).join(', ') || 'no API operation'}${actions.length ? ` with a credential granting ${actions.join(', ')}` : ''}, and spends at most ${bundle.cost ?? 0} µ$ on the account that runs it.`,
    `To run it, open ${page} and press Run on production (every billable call is priced and waits for confirmation there), or Preview to replay the run CI recorded at no cost. Do not send these requests yourself without telling me what each costs first.`,
    '',
    ...bundle.steps.flatMap((step, index) => [`Step ${index + 1}: ${step.name} (${step.language})`, `\`\`\`${step.language}`, step.source.trimEnd(), '```', ''])
  ].join('\n');
  return { description: `Docs example ${bundle.id}`, messages: [{ role: 'user', content: { type: 'text', text } }] };
}

/** Forget the cached index (tests). */
export function resetDocsCache() { cached = null; }
