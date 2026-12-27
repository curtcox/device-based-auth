/** Saving what a page made as a file. */
import { h } from './html.js';

/** Save text as a file in the browser's downloads. */
export function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Today's date (UTC) for a file name. */
export const stamp = () => new Date().toISOString().slice(0, 10);
