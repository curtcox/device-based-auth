import { api } from './api.js';
import { h, money, notice, replace, date } from './html.js';
import { state, errorBox, busy, render, flash } from './dashboard.js';

/** Joined sites: all upstream text is rendered through text nodes, never HTML. */
export async function sitesView() {
  const data = await api('/api/v1/joined');
  const chosen = new Set(data.service_credential?.sites || []);
  const feedback = h('div', { role: 'status' });
  const form = h('form', { class: 'stack', id: 'joined-consent' });
  const cards = data.sites.map(site => {
    const card = h('article', { class: 'card stack' }, h('h2', {}, site.site));
    if (site.site !== 'devicebasedauth.org') card.append(h('label', { class: 'row' }, h('input', { type: 'checkbox', name: 'site', value: site.site, checked: chosen.has(site.site) }), 'Show this balance here'));
    if (site.joined) {
      card.append(h('p', {}, h('strong', {}, money(site.balance_microdollars)), site.stale ? ' · stale' : ''),
        h('p', {}, `Status: ${site.status} · spent this month: ${money(site.spent_month_microdollars)}`),
        h('p', { class: 'muted small' }, `Held: ${money(site.held_microdollars)} · daily cap: ${site.caps.daily_microdollars === null ? 'none' : money(site.caps.daily_microdollars)} · monthly cap: ${site.caps.monthly_microdollars === null ? 'none' : money(site.caps.monthly_microdollars)}`),
        h('p', { class: 'small' }, 'As of ', date(site.as_of)),
        h('div', { class: 'actions' }, h('a', { href: site.links.deposit, target: '_blank', rel: 'noopener' }, 'Add credit'), h('a', { href: site.links.dashboard, target: '_blank', rel: 'noopener' }, 'Account and history')));
    } else card.append(h('p', { class: 'muted' }, site.reason === 'consent_required' ? 'Enable sharing to check this account.' : site.reason === 'account_not_linked' ? 'Account not linked.' : site.reason),
      h('a', { href: site.link_url, target: '_blank', rel: 'noopener' }, 'Open site to link your DBA account'));
    return card;
  });
  form.append(...cards, h('p', { class: 'muted small' }, `Enabling or changing sharing costs ${money(state.config.prices.issue)}; automatic renewal costs ${money(state.config.prices.renew)} every 30 days while recently used. Each joined read costs ${money(state.config.prices.joined_read)}, including this page; siblings charge their normal read prices on refresh. Their summaries are cached for 60 seconds.`),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, 'Save balance sharing'),
      h('button', { type: 'button', class: 'secondary', onclick: async event => {
        await busy(event.currentTarget.parentNode, async () => {
          try { await api('/api/v1/joined', { method: 'DELETE' }); flash('success', 'Balance sharing stopped.'); await render(); } catch (error) { replace(feedback, errorBox(error)); }
        });
      } }, 'Stop sharing')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const sites = [...form.querySelectorAll('input[name="site"]:checked')].map(input => input.value);
      try {
        await api('/api/v1/joined', { method: sites.length ? 'POST' : 'DELETE', ...(sites.length ? { body: { sites } } : {}) });
        flash('success', sites.length ? 'Balance sharing saved.' : 'Balance sharing stopped.'); await render();
      } catch (error) { replace(feedback, errorBox(error)); }
    });
  });
  return h('div', { class: 'stack' }, h('h1', {}, 'Sites'),
    h('p', {}, 'Total reported balance: ', h('strong', { id: 'joined-total' }, money(data.total_balance_microdollars))),
    h('p', { class: 'muted' }, `Sharing is ${data.state}. A missing site is excluded from the total; stale balances may have changed.`),
    ...data.errors.map(e => notice('warn', `${e.site}: ${e.code}. Last available data is shown when possible.`)), form, feedback,
    h('button', { type: 'button', class: 'secondary', onclick: async event => {
      await busy(event.currentTarget.parentNode, async () => {
        try { await api('/api/v1/joined?fresh=1'); await render(); } catch (error) { replace(feedback, errorBox(error)); }
      });
    } }, 'Refresh site balances'));
}
