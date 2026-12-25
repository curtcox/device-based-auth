/**
 * A link to a dashboard page for one account's owner (todo/right_account.md `^ra-links`). It names
 * the account in the fragment, which reaches no server log or Referer header, and the page then
 * takes no other: frontend/js/link-account.js reads it. A docs prefill would come after it.
 * @param {string} page the page's hash, such as '#approvals' or '#credential/crd_…'
 */
export function dashboardLink(env, page, account) {
  return `${env.APP_ORIGIN || ''}/app.html${page || '#credentials'}${account ? `&account=${encodeURIComponent(account)}` : ''}`;
}
