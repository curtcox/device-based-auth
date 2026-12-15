/**
 * Reads kit metadata out of hand-written HTML pages (spec/docs-manifest.md §4.1). The code lives
 * in src/publish.js, so siblings get it with a released kit; re-exported here for Node callers.
 */
export { decodeEntities, htmlText, readHtmlPage } from '../src/publish.js';
