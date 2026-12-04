/**
 * The docs-coverage report (todo/interactive_docs.md DX11): which operations no example calls,
 * which concepts no guide or example uses, which error codes have no hint, and how many examples
 * each site has. Published as /docs/coverage.json and /docs/coverage.html with every build, so
 * the gaps the content waves (DX7–DX9) close are visible without reading the source.
 */
import { escapeHtml } from '../src/escape.js';

export const COVERAGE_FORMAT = 'dba-docs-coverage/1';
const usedBy = (entry, kinds) => (entry.links?.used_by || []).filter(id => kinds.some(kind => id.includes(`:${kind}/`)));

/**
 * @param {object[]} entries the built entries (with generated used_by links)
 * @param {{ site: string, kit: string, hinted?: (entry: object) => boolean }} options
 * @returns {object}
 */
export function coverageReport(entries, { site, kit, hinted = () => true }) {
  const own = entries.filter(entry => entry.site === site);
  const of = kind => own.filter(entry => entry.kind === kind).sort((a, b) => a.id.localeCompare(b.id));
  const part = (items, covered) => {
    const missing = items.filter(entry => !covered(entry)).map(entry => entry.id);
    return { total: items.length, covered: items.length - missing.length, missing };
  };
  const examples = of('example');
  return {
    format: COVERAGE_FORMAT, site, kit,
    operations_with_examples: part(of('operation'), entry => usedBy(entry, ['example']).length > 0),
    concepts_used: part(of('concept'), entry => usedBy(entry, ['example', 'guide']).length > 0),
    errors_with_hints: part(of('error'), hinted),
    examples: { total: examples.length, by_status: examples.reduce((counts, entry) => ({ ...counts, [entry.status]: (counts[entry.status] || 0) + 1 }), {}) }
  };
}

const percent = ({ total, covered }) => (total ? `${Math.round((100 * covered) / total)}%` : '—');

/**
 * The report as a page body.
 * @param {object} report from coverageReport
 * @param {(id: string) => string | null} url an entry's URL
 */
export function coverageBody(report, url) {
  const rows = [['API operations called by an example', report.operations_with_examples], ['Concepts used by a guide or example', report.concepts_used], ['Error codes with a hint', report.errors_with_hints]];
  // Linked lists for operations and concepts; error codes (hundreds) as plain text, to stay small.
  const item = id => { const href = url(id); return `<li>${href ? `<a href="${escapeHtml(href)}"><code>${escapeHtml(id)}</code></a>` : `<code>${escapeHtml(id)}</code>`}</li>`; };
  const list = (title, part, linked = true) => (part.missing.length ? `<details><summary>${escapeHtml(title)}: ${part.missing.length} not yet</summary>${linked ? `<ul>${part.missing.map(item).join('')}</ul>` : `<p>${part.missing.map(id => `<code>${escapeHtml(id.split('/').pop())}</code>`).join(', ')}</p>`}</details>` : '');
  return `<h1>Docs coverage</h1>
<p class="lead">What the docs explain and show so far, generated with every build (also as <a href="coverage.json">coverage.json</a>). ${report.examples.total} runnable examples.</p>
<table><thead><tr><th>Measure</th><th>Covered</th><th>Total</th><th>Share</th></tr></thead><tbody>${rows.map(([title, part]) => `<tr><td>${escapeHtml(title)}</td><td>${part.covered}</td><td>${part.total}</td><td>${percent(part)}</td></tr>`).join('')}</tbody></table>
${rows.map(([title, part], index) => list(title, part, index < 2)).join('\n')}`;
}
