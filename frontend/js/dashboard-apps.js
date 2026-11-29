import { api } from './api.js';
import { h, money, date, dl, notice } from './html.js';

/** Group the visible page by origin and app name; revocation covers every matching page. */
export function appGroups(items, { confirmButton, flash, render }) {
  const groups = new Map();
  for (const cred of items.filter(c => c.app)) {
    const key = JSON.stringify([cred.app.origin, cred.app.name]);
    if (!groups.has(key)) groups.set(key, { app: cred.app, count: 0 });
    groups.get(key).count++;
  }
  if (!groups.size) return null;
  return h('section', { class: 'panel', id: 'app-groups' }, h('h2', {}, 'Apps'), [...groups.values()].map(({ app, count }) => h('div', { class: 'stack' },
    h('p', {}, h('strong', {}, app.name), ' · ', h('span', { class: 'mono small' }, app.origin), ` · ${count} on this page`),
    confirmButton('Revoke app', `Revoke every credential for ${app.name} at ${app.origin}, including credentials on other pages?`, async () => {
      const result = await api('/api/v1/revoke-app', { method: 'POST', body: { name: app.name, origin: app.origin } });
      flash('success', `Revoked ${result.count} app credentials.`); await render();
    }))));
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
    cred.state === 'active' ? check : null);
}
