import { api } from './api.js';
import { h, money, notice, replace, date } from './html.js';
import { state, view, errorBox, busy, render, flash } from './dashboard.js';
import { siteEventsForm } from './dashboard-site-events.js';

/** Joined sites: all upstream text is rendered through text nodes, never HTML. */
export async function sitesView(options = {}) {
  const [data, claudeLinked] = await Promise.all([
    api(`/api/v1/joined${options.fresh ? '?fresh=1' : ''}`),
    api('/api/v1/claude/linked-billing').catch(() => null)
  ]);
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
  form.append(...cards, h('p', { class: 'muted small' }, `Enabling or changing sharing costs ${money(state.config.prices.issue)}; automatic renewal costs ${money(state.config.prices.renew)} at two-thirds of its 30-day lifetime (about every 20 days) while recently used. Each joined read costs ${money(state.config.prices.joined_read)}, including this page; Hashbin charges 1¢ per refresh; other siblings charge their normal read prices. Their summaries are cached for 60 seconds.`),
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
  return h('div', { class: 'stack' }, h('h1', {}, 'Sites'), data.local_stub ? notice('warn', 'Local simulation: sibling balances are fictional. No sibling account is read or charged.') : null,
    h('p', {}, 'Total reported balance: ', h('strong', { id: 'joined-total' }, money(data.total_balance_microdollars))),
    h('p', { class: 'muted' }, `Sharing is ${data.state}. A missing site is excluded from the total; stale balances may have changed.`),
    ...data.errors.map(e => notice('warn', `${e.site}: ${e.code}. Last available data is shown when possible.`)), form, feedback,
    h('button', { type: 'button', class: 'secondary', onclick: async event => {
      await busy(event.currentTarget.parentNode, async () => {
        try { replace(view, await sitesView({ fresh: true })); } catch (error) { replace(feedback, errorBox(error)); }
      });
    } }, 'Refresh site balances'), claudeLinked?.enabled ? claudeLinkedCard(claudeLinked, feedback) : null,
    data.state === 'active' ? thresholdsForm(data, feedback) : null,
    data.state === 'active' ? await siteEventsForm(data, feedback) : null);
}

/** Claude Linked billing status and controls on the Sites page (AN7, flag anthropic_linked_billing). */
function claudeLinkedCard(info, feedback) {
  const actions = h('div', { class: 'actions' });
  if (info.require_zdr) {
    actions.append(h('a', { href: '#links' }, 'Use an Anthropic workload link instead'));
  } else if (!info.connected) {
    actions.append(h('button', { type: 'button', disabled: !info.configured, onclick: async event => {
      await busy(event.currentTarget.parentNode, async () => {
        try {
          const started = await api('/api/v1/claude/linked-billing/start', { method: 'POST', body: {} });
          window.location.assign(started.authorize_url);
        } catch (error) { replace(feedback, errorBox(error)); }
      });
    } }, 'Link your Claude organization'));
  } else {
    actions.append(
      h('button', { type: 'button', class: 'secondary', onclick: async event => {
        await busy(event.currentTarget.parentNode, async () => {
          try { await api('/api/v1/claude/linked-billing/check', { method: 'POST', body: {} }); flash('success', 'Claude Linked billing checked.'); await render(); } catch (error) { replace(feedback, errorBox(error)); }
        });
      } }, 'Check status'),
      h('button', { type: 'button', class: 'secondary', onclick: async event => {
        await busy(event.currentTarget.parentNode, async () => {
          try { await api('/api/v1/claude/linked-billing', { method: 'DELETE' }); flash('success', 'Claude Linked billing disconnected.'); await render(); } catch (error) { replace(feedback, errorBox(error)); }
        });
      } }, 'Disconnect')
    );
  }
  const spend = info.spend_month || { month: '', microdollars: 0, calls: 0 };
  return h('article', { class: 'card stack', id: 'claude-linked-billing' },
    h('h2', {}, 'Claude Linked billing'),
    info.require_zdr ? notice('info', 'Disabled because Require ZDR/HIPAA is enabled in Account settings.') : null,
    info.status === 'needs_attention' ? notice('warn', info.last_error?.message || 'Claude Linked billing needs attention; check status or reconnect.') : null,
    h('p', {}, `Status: ${info.status}${info.organization_id ? ` · org ${info.organization_id}` : ''}`),
    info.connected ? h('p', { class: 'muted small' }, `DBA broker fees (${spend.month}): ${money(spend.microdollars)} across ${spend.calls} calls · connection ${info.connection_id}`) : null,
    h('p', { class: 'muted small' }, info.disclosure || ''),
    actions);
}


/** Thresholds explicitly opt into metered monitoring; cache checks never fetch a sibling. */
function thresholdsForm(data, feedback) {
  const inputs = data.sites.map(site => h('label', {}, site.site, h('input', { name: site.site, type: 'number', min: 0, step: 1, placeholder: 'Off', value: data.thresholds?.[site.site] ?? '' })));
  const form = h('form', { class: 'card stack', id: 'joined-thresholds' }, h('h2', {}, 'Low-balance alerts'),
    h('p', { class: 'muted small' }, `Each hourly cache check costs ${money(state.config.prices.joined_read)}; email notices cost ${money(state.config.prices.notice)} when enabled. No sibling is refreshed. Leave a threshold empty to turn it off. Checks pause when the DBA balance cannot pay or sharing expires.`),
    data.alerts_paused ? notice('warn', 'Alert checks paused for insufficient balance. Add credit and save the thresholds to resume.') : null,
    ...inputs, h('button', { type: 'submit' }, 'Save alert thresholds (µ$)'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const thresholds = {};
      for (const input of form.querySelectorAll('input')) if (input.value !== '') thresholds[input.name] = Number(input.value);
      try { await api('/api/v1/joined', { method: 'PATCH', body: { thresholds } }); flash('success', 'Low-balance alert thresholds saved.'); } catch (error) { replace(feedback, errorBox(error)); }
    });
  });
  return form;
}
