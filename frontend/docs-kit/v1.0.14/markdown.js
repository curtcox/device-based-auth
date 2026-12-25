/**
 * A small Markdown renderer for concept files and kit-built pages: headings, paragraphs, lists,
 * fenced code, block quotes, tables, inline code, emphasis and links. Every piece of text is
 * escaped; raw HTML in the source is shown as text, never interpreted. Pure.
 *
 * Kit markers pass through as elements the kit enhances:
 *   <!-- example: dba:example/whoami -->   → <div data-example="dba:example/whoami"></div>
 *   [Grant](dba:concept/grant)             → a link resolved through the manifests (resolve())
 */
import { escapeHtml, safeHref } from './escape.js';
import { slugify, isId } from './ids.js';

/**
 * Render inline Markdown.
 * @param {string} text
 * @param {{ resolve?: (id: string) => string | null }} [options]
 * @returns {string} HTML
 */
export function renderInline(text, options = {}) {
  const out = [];
  const pattern = /(`+)([\s\S]*?[^`])\1(?!`)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_/g;
  let last = 0; let match;
  while ((match = pattern.exec(text))) {
    out.push(escapeHtml(text.slice(last, match.index)));
    if (match[1]) out.push(`<code>${escapeHtml(match[2].trim())}</code>`);
    else if (match[3] !== undefined) {
      const target = match[4];
      if (isId(target)) {
        const href = options.resolve?.(target);
        out.push(`<a href="${escapeHtml(safeHref(href || '#'))}" data-ref="${escapeHtml(target)}">${renderInline(match[3], options)}</a>`);
      } else out.push(`<a href="${escapeHtml(safeHref(options.rewriteHref ? options.rewriteHref(target) : target))}">${renderInline(match[3], options)}</a>`);
    } else if (match[5]) out.push(`<strong>${renderInline(match[5], options)}</strong>`);
    else out.push(`<em>${renderInline(match[6] ?? match[7], options)}</em>`);
    last = pattern.lastIndex;
  }
  out.push(escapeHtml(text.slice(last)));
  return out.join('');
}

const isTableRow = line => /^\s*\|.*\|\s*$/.test(line);
const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

/** A fenced code block, up to its closing fence. */
function fenceBlock({ lines }, i) {
  const fence = /^```\s*([\w+-]*)\s*$/.exec(lines[i]);
  if (!fence) return null;
  const code = []; let j = i + 1;
  while (j < lines.length && !/^```\s*$/.test(lines[j])) { code.push(lines[j]); j += 1; }
  return { next: j + 1, html: `<pre${fence[1] ? ` data-language="${escapeHtml(fence[1])}"` : ''}><code>${escapeHtml(code.join('\n'))}</code></pre>` };
}

/** A kit marker: <!-- example: id --> or <!-- concept: id -->. */
function markerBlock({ lines }, i) {
  const marker = /^<!--\s*(example|concept):\s*([^\s]+)\s*-->$/.exec(lines[i].trim());
  return marker ? { next: i + 1, html: `<div data-${marker[1]}="${escapeHtml(marker[2])}"></div>` } : null;
}

/** A heading, with an id unique in the document, recorded in `headings`. */
function headingBlock(doc, i) {
  const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(doc.lines[i]);
  if (!heading) return null;
  const level = Math.min(6, heading[1].length + doc.offset);
  let id = slugify(heading[2]); let n = 2;
  while (doc.used.has(id)) id = `${slugify(heading[2])}-${n++}`;
  doc.used.add(id);
  doc.headings.push({ level, text: heading[2].replace(/[`*_]/g, ''), id });
  return { next: i + 1, html: `<h${level} id="${id}">${renderInline(heading[2], doc.options)}</h${level}>` };
}

/** A bulleted or numbered list, up to a blank line; unmarked lines continue the item before. */
function listBlock({ lines, options }, i) {
  if (!/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) return null;
  const tag = /^\s*\d/.test(lines[i]) ? 'ol' : 'ul';
  const items = []; let j = i;
  while (j < lines.length && lines[j].trim()) {
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[j]);
    if (item) items.push(item[2]); else items[items.length - 1] += ` ${lines[j].trim()}`;
    j += 1;
  }
  return { next: j, html: `<${tag}>${items.map(item => `<li>${renderInline(item, options)}</li>`).join('')}</${tag}>` };
}

/** A block quote, rendered as Markdown itself. */
function quoteBlock({ lines, options }, i) {
  if (!lines[i].startsWith('>')) return null;
  const quote = []; let j = i;
  while (j < lines.length && lines[j].startsWith('>')) { quote.push(lines[j].replace(/^>\s?/, '')); j += 1; }
  return { next: j, html: `<blockquote>${renderMarkdown(quote.join('\n'), options).html}</blockquote>` };
}

/** A table: a header row, a --- separator row, then rows while they look like rows. */
function tableBlock({ lines, options }, i) {
  if (!isTableRow(lines[i]) || !(i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1]))) return null;
  const head = cells(lines[i]); let j = i + 2;
  const rows = [];
  while (j < lines.length && isTableRow(lines[j])) { rows.push(cells(lines[j])); j += 1; }
  return { next: j, html: `<table><thead><tr>${head.map(cell => `<th>${renderInline(cell, options)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${renderInline(cell, options)}</td>`).join('')}</tr>`).join('')}</tbody></table>` };
}

/** The blocks, in the order they are tried; a line none of them starts is paragraph text. */
const BLOCKS = [fenceBlock, markerBlock, headingBlock, listBlock, quoteBlock, tableBlock];

/**
 * Render a Markdown document.
 * @param {string} source
 * @param {{ resolve?: (id: string) => string | null, headingOffset?: number, rewriteHref?: (href: string) => string }} [options]
 * @returns {{ html: string, headings: { level: number, text: string, id: string }[] }}
 */
export function renderMarkdown(source, options = {}) {
  const doc = { lines: source.replace(/\r\n/g, '\n').split('\n'), headings: [], used: new Set(), options, offset: options.headingOffset || 0 };
  const html = []; const paragraph = [];
  const flush = () => { if (paragraph.length) { html.push(`<p>${renderInline(paragraph.join(' '), options)}</p>`); paragraph.length = 0; } };
  let i = 0;
  while (i < doc.lines.length) {
    const block = blockAt(doc, i);
    if (block) { flush(); html.push(block.html); i = block.next; continue; }
    const line = doc.lines[i];
    if (!line.trim()) flush(); else paragraph.push(line.trim());
    i += 1;
  }
  flush();
  return { html: html.join('\n'), headings: doc.headings };
}

/** The first block that starts at line i, rendered, or null. */
function blockAt(doc, i) {
  for (const block of BLOCKS) {
    const found = block(doc, i);
    if (found) return found;
  }
  return null;
}
