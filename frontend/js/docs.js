/** Docs page: a copy button on every code block, and the docs kit (search, link previews, runner). */
import { copyButton } from './html.js';
import { enhance } from '/docs-kit/enhance.js';

for (const pre of document.querySelectorAll('.docs-body pre, .docs-kit pre:not(.docs-output)')) {
  if (pre.closest('.docs-cell')) continue;
  const button = copyButton('Copy', () => pre.textContent, { class: 'secondary small copy-code', 'aria-label': 'Copy this code' });
  pre.before(button);
}
enhance();
