/**
 * A site's docs as one plain-text file for agents (todo/interactive_docs.md DX10): every concept in
 * full, every runnable example with its steps, and every entry of the dba-docs/1 manifest as a
 * line, so an agent can read the docs in one fetch without parsing HTML. Generated with the rest of
 * the docs; nothing in it is written by hand.
 */
import { exampleBundle } from './examples.mjs';

const KIND_TITLES = { concept: 'Concepts', guide: 'Guides', example: 'Examples', operation: 'API operations', error: 'Error codes', price: 'Prices', tool: 'MCP tools', cli: 'CLI commands', vendor: 'Vendors' };
const absolute = (origin, url) => (/^https?:/.test(url) ? url : `${origin}${url}`);
/** A concept's Markdown under its own ### heading: its headings two levels down, its links absolute. */
const nested = (body, origin) => body.trim().replace(/^(#{1,4}) /gm, (_, hashes) => `${'#'.repeat(Math.min(6, hashes.length + 2))} `).replace(/\]\(\//g, `](${origin}/`);

/**
 * @param {{ name: string, origin: string, entries: object[], intro?: string }} options entries with _render (concepts, examples)
 * @returns {string}
 */
export function llmsDocs({ name, origin, entries, intro = '' }) {
  const out = [`# ${name} docs for agents`, '', `> Every concept in full, every runnable example with its steps, and an index of every docs entry (id, title, URL). Generated from ${origin}/docs/manifest.json (dba-docs/1); search the same entries with ${origin}/docs/search-index.json or the docs_search MCP tool.`, ''];
  if (intro) out.push(intro, '');
  out.push('Entry ids are `<site>:<kind>/<slug>`; a link written as an id inside a concept points at that entry in the index at the end.', '');
  const byKind = kind => entries.filter(entry => entry.kind === kind).sort((a, b) => a.id.localeCompare(b.id));

  out.push('## Concepts', '');
  for (const entry of byKind('concept')) {
    out.push(`### ${entry.title} (${entry.id})`, '', `${absolute(origin, entry.url)}`, '', entry.summary, '', nested(entry._render.body, origin), '');
    const links = Object.entries(entry.links || {}).filter(([, ids]) => ids?.length);
    if (links.length) out.push(...links.map(([type, ids]) => `${type.replace('_', ' ')}: ${ids.join(', ')}`), '');
  }

  out.push('## Runnable examples', '', `Each runs in CI before it is published. To run one with your own account, open its page and press Run on production: the runner prices every billable call first and waits for your confirmation. Preview replays the recorded run for free.`, '');
  for (const entry of byKind('example')) {
    const bundle = exampleBundle(entry);
    out.push(`### ${bundle.title} (${bundle.id})`, '', absolute(origin, entry.url), '', bundle.summary, '', `Uses: ${bundle.uses.join(', ')}. Spends at most ${bundle.cost} µ$.`, '');
    for (const [index, step] of bundle.steps.entries()) out.push(`Step ${index + 1}: ${step.name} (${step.language})`, '', `\`\`\`${step.language}`, step.source.trimEnd(), '```', '');
  }

  out.push('## Index of every entry', '');
  for (const [kind, title] of Object.entries(KIND_TITLES)) {
    const items = byKind(kind);
    if (!items.length) continue;
    out.push(`### ${title}`, '', ...items.map(entry => `- ${entry.id}: ${entry.title} ${absolute(origin, entry.url)}`), '');
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
