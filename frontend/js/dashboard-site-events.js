import { api } from './api.js';
import { h, money, notice, replace, date } from './html.js';
import { state, errorBox, busy, render, flash } from './dashboard.js';

/**
 * Site events through subetha (STATUS B11 J7): which linked sites may publish which event types to
 * one subetha topic, within a monthly budget. Everything shown comes from DBA's own API.
 */
export async function siteEventsForm(joined, feedback) {
  const data = await api('/api/v1/joined/events');
  const linked = new Set(joined.sites.filter(site => site.joined).map(site => site.site));
  linked.add('devicebasedauth.org');
  const current = data.state === 'active' ? data.sources : {};
  const form = h('form', { class: 'card stack', id: 'site-events' }, h('h2', {}, 'Site events'),
    h('p', { class: 'muted small' }, 'Let DBA and linked sites publish selected signed events (provider links failing or reaching their cap, low balance, finished runs, expiring content…) to one of your subetha topics. From there subetha can push them to your devices, a webhook, or a cronly job trigger.'));
  if (data.state === 'active') form.append(notice('success', `On: publishing to ${data.topic}, up to ${money(data.budget_microdollars_per_month)} a month. Renews ${date(new Date(data.expires_at * 1000).toISOString())} at the latest while used.`));
  else if (data.state === 'paused') form.append(notice('warn', 'Paused: the consent expired or was revoked. Save it again to resume.'));
  if (!linked.has('subetha.us')) form.append(notice('warn', 'Link subetha.us and show its balance above first: events are delivered through subetha.'));
  const topic = h('input', { name: 'topic', required: true, value: data.topic || '@me/events', pattern: '^(@[a-z0-9-]{1,39}/[A-Za-z0-9_-]{1,64}|t_[a-z2-7]{26})$', 'aria-label': 'subetha topic' });
  const budget = h('input', { name: 'budget', type: 'number', min: 0.01, max: 100, step: 0.01, required: true, value: ((data.budget_microdollars_per_month || 1_000_000) / 1e6).toFixed(2), 'aria-label': 'Monthly budget in dollars' });
  form.append(h('label', {}, 'Topic (@me/ is your subetha handle) ', topic), h('label', {}, 'Monthly publishing budget on subetha ($) ', budget));
  for (const [site, types] of Object.entries(data.available)) {
    const box = h('fieldset', { class: 'stack' }, h('legend', {}, site));
    if (!linked.has(site)) box.append(h('p', { class: 'muted small' }, 'Not linked and shown above; it cannot send events yet.'));
    for (const type of types) box.append(h('label', { class: 'row' }, h('input', { type: 'checkbox', name: 'type', value: `${site} ${type}`, disabled: !linked.has(site), checked: !!current[site]?.includes(type) }), type));
    form.append(box);
  }
  form.append(h('p', { class: 'muted small' }, `Turning events on or changing them costs ${money(state.config.prices.issue)}; renewal costs ${money(state.config.prices.renew)} about every 20 days, only while a site used it in the last 30 days. Each selected DBA link notice costs ${money(state.config.prices.provider_event)} from your DBA balance, separate from the link’s token and model fee cap; this prepays up to two delivery attempts. Notices are skipped if your DBA balance cannot cover them. Each message is also paid from your subetha balance at its normal price, within the budget. Sites pay devicebasedauth.org ${money(state.config.prices.event_token)} per publish token.`),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, 'Save site events'),
      data.state === 'off' ? null : h('button', { type: 'button', class: 'secondary', onclick: async event => {
        await busy(event.currentTarget.parentNode, async () => {
          try { await api('/api/v1/joined/events', { method: 'DELETE' }); flash('success', 'Site events stopped.'); await render(); } catch (error) { replace(feedback, errorBox(error)); }
        });
      } }, 'Stop site events')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const sources = {};
      for (const input of form.querySelectorAll('input[name="type"]:checked')) { const [site, type] = input.value.split(' '); (sources[site] ||= []).push(type); }
      try {
        await api('/api/v1/joined/events', { method: 'POST', body: { topic: topic.value.trim(), sources, budget_microdollars_per_month: Math.round(Number(budget.value) * 100) * 10_000 } });
        flash('success', 'Site events saved.'); await render();
      } catch (error) { replace(feedback, errorBox(error)); }
    });
  });
  return form;
}
