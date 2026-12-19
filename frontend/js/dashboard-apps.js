import { api } from './api.js';
import { h, money, date, dl, notice } from './html.js';
import { withHelp } from './help.js';

/** Group the visible page by origin and app name; revocation covers every matching page. */
export function appGroups(items, { confirmButton, flash, render }) {
  const groups = new Map();
  for (const cred of items.filter(c => c.app)) {
    const key = JSON.stringify([cred.app.origin, cred.app.name]);
    if (!groups.has(key)) groups.set(key, { app: cred.app, count: 0 });
    groups.get(key).count++;
  }
  if (!groups.size) return null;
  return h('section', { class: 'panel', id: 'app-groups' }, h('h2', {}, 'Apps'),
    h('p', { class: 'muted small' }, 'Web apps you approved, grouped by name and the web address they run at. Each may hold credentials on several devices.'),
    [...groups.values()].map(({ app, count }) => h('div', { class: 'stack' },
      h('p', {}, h('strong', {}, app.name), ' · ', h('span', { class: 'mono small' }, app.origin), ` · ${count} on this page`),
      confirmButton('Revoke app', `Revoke every credential for ${app.name} at ${app.origin}, including credentials on other pages?`, async () => {
        const result = await api('/api/v1/revoke-app', { method: 'POST', body: { name: app.name, origin: app.origin } });
        flash('success', `Revoked ${result.count} app credentials.`); await render();
      }, { help: `Revokes every credential this app holds on any of your devices, including ones not listed on this page, so it stops working on every site within about a minute. Use it when you no longer trust or use ${app.name}. Free, and it cannot be undone: the app must ask for your approval again.` }))));
}

/** Monitoring status belongs beside the app's credential, including a deliberate resume action. */
export function appBudgetPanel(cred, { flash, render, checkPrice }) {
  if (!cred.app_budget) return null;
  const budget = cred.app_budget;
  const check = h('button', { type: 'button', class: 'secondary', onclick: async () => {
    check.disabled = true;
    try { await api(`/api/v1/credentials/${encodeURIComponent(cred.cid)}/budget`); await render(); }
    catch (error) { flash('error', error.message); check.disabled = false; }
  } }, `${budget.state === 'paused' ? 'Resume and check' : 'Check now'} (${money(checkPrice)} plus site reads)`);
  return h('section', { class: 'panel stack', id: 'app-budget' }, h('h2', {}, cred.app.name), h('p', { class: 'mono' }, cred.app.origin),
    dl([['Combined monthly limit', money(budget.limit_microdollars)], ['Last reported combined spend', budget.spent_microdollars === undefined ? 'Not checked yet' : money(budget.spent_microdollars)], ['Monitoring', budget.state], ['Last check', budget.checked_at ? date(budget.checked_at / 1000, true) : 'Pending'], ['Next check', budget.next_check_at ? date(budget.next_check_at / 1000, true) : 'Paused'], ['On reaching the limit', budget.action]]),
    budget.pause_reason ? notice('warn', `Monitoring paused: ${budget.pause_reason}. Add funds or restore joined sharing, then resume here.`) : null,
    budget.errors?.length ? notice('warn', 'Some sites did not report current spend. Per-site caps still apply; the combined total is incomplete.') : null,
    cred.state === 'active' ? withHelp(check, `Asks each site now for this app's spend this month and compares the total with its limit, charging ${money(checkPrice)} plus a read at each site.${budget.state === 'paused' ? ' It also restarts the regular checks.' : ''} If the total has reached the limit, ${budget.action === 'revoke' ? 'its credential is revoked' : 'sites that check online refuse it until next month'} at once.`) : null);
}
