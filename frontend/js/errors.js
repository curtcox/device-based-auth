/**
 * How pages show an API error: the server's message, then a link to the docs entry that says what
 * it means and how to fix it. Every code the server can send has an entry in the error reference
 * (/docs/api/errors.html), and scripts/error-hints.test.js fails for one without a fix. A code
 * whose fix needs steps links to a guide instead.
 */
import { h, notice } from './html.js';
import { describe, hint } from './help.js';

let tell = () => {};
/** Tells `listener` each error a page shows (problem-reports.js); a page without one loses nothing. */
export function onErrorShown(listener) { tell = listener; }

/** Codes explained step by step in a guide. */
const GUIDES = {
  no_reverify_gate: '/docs/accounts.html#no-gate',
  reverification_required: '/docs/accounts.html#confirm',
  no_recovery_gate: '/docs/accounts.html#recover',
  no_other_way_in: '/docs/accounts.html#recover'
};

/**
 * The docs page for an error, or null when the error did not come from the API (a blocked
 * popup, a cancelled passkey): those have no entry, so their message has to be enough.
 * @param {{ code?: string, status?: number }} error
 */
export function errorDocsUrl(error) {
  if (!error?.status || !/^[a-z][a-z0-9_]{2,63}$/.test(error.code || '') || error.code === 'http_error') return null;
  return GUIDES[error.code] || `/docs/api/errors.html#${error.code}`;
}

/** The link to an error's docs entry (in a new tab, so nothing typed on this page is lost), or null. */
export function errorDocsLink(error) {
  const href = errorDocsUrl(error);
  return href ? h('a', { class: 'error-docs', href, target: '_blank', rel: 'noopener' }, 'What this means and how to fix it') : null;
}

/** An error's message and its docs link, as children for a notice. `prefix` says what failed. */
export function errorText(error, prefix = '') {
  tell(error);
  const message = String(error?.message || error);
  const link = errorDocsLink(error);
  return [`${prefix}${message}`, link ? [/[.!?]$/.test(message) ? ' ' : '. ', link, '.'] : null];
}

/** The way back in after a sign-in ended, as children for a notice. */
export function signInAgain() {
  const why = hint('Your sign-in has ended. Reloading the page shows the sign-in screen; nothing on your account changes.');
  return [describe(h('button', { type: 'button', class: 'link', onclick: () => location.reload() }, 'Sign in again'), why), h('br'), why];
}

/** A notice for an error. */
export function errorNotice(error, prefix) { return notice('error', ...errorText(error, prefix), error?.signInEnded ? [' ', signInAgain()] : null); }
