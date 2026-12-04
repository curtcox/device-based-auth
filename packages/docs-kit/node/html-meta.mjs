/**
 * Reads kit metadata out of hand-written HTML pages (spec/docs-manifest.md §4.1): the
 * <script type="application/json" id="dba-docs"> block, the title, h2/h3 sections with their
 * text, and the data-concept / data-op / data-example / data-ref references in the page.
 */
import { slugify } from '../src/ids.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', micro: 'µ', times: '×' };

/** Decode the few entities the pages use, and numeric ones. */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (whole, name) => {
    if (name[0] === '#') return String.fromCodePoint(name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Visible text of an HTML fragment, whitespace collapsed. */
export function htmlText(html) {
  return decodeEntities(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * Extract a page's metadata.
 * @param {string} html
 * @param {string} name file name for error messages
 * @returns {{ meta: object | null, title: string, description: string, sections: { id: string, title: string, text: string }[], refs: string[], text: string }}
 */
export function readHtmlPage(html, name) {
  const block = /<script type="application\/json" id="dba-docs">([\s\S]*?)<\/script>/.exec(html);
  let meta = null;
  if (block) {
    try { meta = JSON.parse(block[1]); } catch (error) { throw new Error(`${name}: the dba-docs block is not JSON (${error.message})`); }
  }
  const title = htmlText(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '').replace(/\s+[—-]\s+[^—-]+$/, '');
  const description = decodeEntities(/<meta name="description" content="([^"]*)"/i.exec(html)?.[1] || '');
  const main = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] || html;
  const refs = [...main.matchAll(/data-(?:concept|op|example|ref)="([^"]+)"/g)].map(match => decodeEntities(match[1]));
  // Sections: the text between one h2/h3 and the next. A heading without an id gets the slug the
  // kit's page script gives it at run time (enhance.js), so search results can link to it.
  const sections = []; const used = new Set();
  const parts = main.split(/(?=<h[23][\s>])/i);
  for (const part of parts) {
    const heading = /^<h[23]([^>]*)>([\s\S]*?)<\/h[23]>/i.exec(part);
    if (!heading) continue;
    const headingTitle = htmlText(heading[2]);
    let id = /\sid="([^"]+)"/.exec(heading[1])?.[1];
    if (!id) { id = slugify(headingTitle); let n = 2; while (used.has(id)) id = `${slugify(headingTitle)}-${n++}`; }
    used.add(id);
    sections.push({ id, title: headingTitle, text: htmlText(part.slice(heading[0].length)) });
  }
  return { meta, title, description, sections, refs, text: htmlText(main) };
}
