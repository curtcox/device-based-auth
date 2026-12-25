/**
 * The account a dashboard link is for: `#<page>&account=<id>`, before any `&prefill=`
 * (src/utils/dashboard-link.js makes them, todo/right_account.md `^ra-links`).
 */
const NAMED = /&account=([^&]*)/;

/**
 * Split a hash route from the account it names.
 * @param {string} raw the hash without its '#'
 * @returns {{ route: string, account: string | null }} account is null for an unreadable id too
 */
export function splitAccount(raw) {
  const at = raw.indexOf('&prefill=');
  const [page, rest] = at < 0 ? [raw, ''] : [raw.slice(0, at), raw.slice(at)];
  const named = NAMED.exec(page)?.[1];
  if (named === undefined) return { route: raw, account: null };
  let account = null;
  try { account = decodeURIComponent(named); } catch { /* not an id */ }
  return { route: page.replace(NAMED, '') + rest, account: /^[A-Za-z0-9_:-]{1,128}$/.test(account ?? '') ? account : null };
}
