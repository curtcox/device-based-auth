/** Docs page: a copy button on every code block, and the docs kit (search, link previews, runner). Notes of features that are on are hidden. */
import { copyButton } from './html.js';
import { hideNotesOfWhatIsOn } from './not-yet.js';
import { enhance } from '/docs-kit/enhance.js';

for (const pre of document.querySelectorAll('.docs-body pre, .docs-kit pre:not(.docs-output)')) {
  if (pre.closest('.docs-cell')) continue;
  const button = copyButton('Copy', () => pre.textContent, { class: 'secondary small copy-code', 'aria-label': 'Copy this code' });
  pre.before(button);
}
enhance();
hideNotesOfWhatIsOn();

/**
 * A long reference list is split into parts (errors.html, errors-2.html, …), and which part an
 * entry is on changes as entries are added. Links name the first part; when the entry is not on
 * it, go to the part that has it.
 */
async function findInOtherParts() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (!/^[\w-]+$/.test(id) || document.getElementById(id)) return;
  const parts = [...document.querySelectorAll('main a[href]')].filter(a => /^[a-z-]+-\d+\.html$/.test(a.getAttribute('href')));
  for (const part of parts) {
    const response = await fetch(part.href).catch(() => null);
    if (response?.ok && (await response.text()).includes(`<section id="${id}"`)) { location.replace(`${part.href}#${id}`); return; }
  }
}
window.addEventListener('hashchange', findInOtherParts);
findInOtherParts();
