// The check behind the help tests (frontend/js/help.js has the convention): every visible field
// and button on a page has help text tied to it with aria-describedby, and the page opens with an
// intro saying what it is for. Collapsed sections are opened first, so what they hold is checked.
import { expect } from './test.js';

/**
 * Problems on the current page: fields and buttons without help, and a missing intro.
 * @param {import('@playwright/test').Page} page
 * @param {{ scope?: string, intro?: boolean }} [options] scope is the element checked (default
 *   main); intro false skips the intro check (a panel inside a page that has one)
 * @returns {Promise<string[]>}
 */
async function helpProblems(page, { scope = 'main', intro = true } = {}) {
  await page.evaluate(() => { for (const d of document.querySelectorAll('main details:not([open])')) d.open = true; });
  return page.evaluate(({ scope, intro }) => {
    const root = document.querySelector(scope);
    if (!root) return [`nothing matches ${scope}`];
    const text = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();
    const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const description = el => (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
      .map(id => text(document.getElementById(id))).filter(Boolean).join(' ');
    const label = el => el.getAttribute('aria-label') || [...(el.labels || [])].map(text).join(' ') || text(el) || el.name || el.outerHTML.slice(0, 80);
    const problems = [];
    for (const el of root.querySelectorAll('input:not([type=hidden]), select, textarea, button')) {
      if (!visible(el) || el.closest('[data-help-exempt]')) continue;
      const said = description(el);
      // Help says more than the control's own name does.
      if (said.length < 12) problems.push(`${location.pathname}${location.hash}: ${el.tagName.toLowerCase()} "${label(el).slice(0, 60)}" has no help`);
    }
    if (intro) {
      const block = root.querySelector('.page-intro');
      if (!block || text(block).length < 40) problems.push(`${location.pathname}${location.hash}: no .page-intro saying what the page is for`);
    }
    return problems;
  }, { scope, intro });
}

/** Fail the test when the current page lacks help (see helpProblems), once it had time to finish loading. */
export async function expectHelp(page, options) {
  await expect.poll(() => helpProblems(page, options), { message: 'fields and buttons without help (frontend/js/help.js)' }).toEqual([]);
}
