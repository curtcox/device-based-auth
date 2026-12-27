import { api } from './api.js';
import { h, money, notice, replace, date } from './html.js';
import { state, view, errorBox, busy, render, flash, reveal, flashError } from './dashboard.js';
import { vendorTrip } from './vendor-trip.js';
import { siteEventsForm, siteEventsWithoutSharing } from './dashboard-site-events.js';
import { pageIntro, labeled, checkLabel, withHelp } from './help.js';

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
    if (site.site !== 'devicebasedauth.org') card.append(checkLabel(h('input', { type: 'checkbox', name: 'site', value: site.site, checked: chosen.has(site.site) }), 'Show this balance here',
      `Tick, then save, to let devicebasedauth.org read your account summary on ${site.site} (balance, spending, caps and status). It can only read: it cannot spend or change anything there.`));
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
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save balance sharing'),
      `Gives devicebasedauth.org read-only access to the ticked sites, replacing any earlier choice. Charges ${money(state.config.prices.issue)} each time you save. Saving with nothing ticked stops sharing. You may be asked to confirm your sign-in first.`),
    withHelp(h('button', { type: 'button', class: 'secondary', onclick: async event => {
      await busy(event.currentTarget.closest('.actions'), async () => {
        try { await api('/api/v1/joined', { method: 'DELETE' }); flash('success', 'Balance sharing stopped.'); await render(); } catch (error) { reveal(feedback, errorBox(error)); }
      });
    } }, 'Stop sharing'), 'Takes back devicebasedauth.org’s read access to every site at once. Other sites’ balances leave this page, and your low-balance alert thresholds are deleted. Site events keep running until you stop them; changing them needs sharing on again.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const sites = [...form.querySelectorAll('input[name="site"]:checked')].map(input => input.value);
      try {
        await api('/api/v1/joined', { method: sites.length ? 'POST' : 'DELETE', ...(sites.length ? { body: { sites } } : {}) });
        flash('success', sites.length ? 'Balance sharing saved.' : 'Balance sharing stopped.'); await render();
      } catch (error) { reveal(feedback, errorBox(error)); }
    });
  });
  return h('div', { class: 'stack' }, h('h1', {}, 'Sites'), sitesIntro(), data.local_stub ? notice('warn', 'Local simulation: sibling balances are fictional. No sibling account is read or charged.') : null,
    h('p', {}, 'Total reported balance: ', h('strong', { id: 'joined-total' }, money(data.total_balance_microdollars))),
    h('p', { class: 'muted' }, `Sharing is ${data.state}. A missing site is excluded from the total; stale balances may have changed.`),
    ...data.errors.map(e => notice('warn', `${e.site}: ${e.code}. Last available data is shown when possible.`)), form, feedback,
    withHelp(h('button', { type: 'button', class: 'secondary', onclick: async event => {
      await busy(event.currentTarget.closest('.stack'), async () => {
        try { replace(view, await sitesView({ fresh: true })); } catch (error) { reveal(feedback, errorBox(error)); }
      });
    } }, 'Refresh site balances'), `Reads every shared site again now, instead of using a copy up to 60 seconds old. Costs ${money(state.config.prices.joined_read)}, plus what each site charges for a refresh (Hashbin 1¢).`), claudeLinked?.enabled ? claudeLinkedCard(claudeLinked, feedback) : null,
    data.state === 'active' ? thresholdsForm(data, feedback) : null,
    data.state === 'active' ? await siteEventsForm(data, feedback) : await siteEventsWithoutSharing(feedback));
}

/** What the Sites page is for, and how sharing works. */
function sitesIntro() {
  return pageIntro({
    what: 'See your balances on the sibling sites beside your devicebasedauth.org balance, choose which sites devicebasedauth.org may read, and set low-balance alerts and site events.',
    why: 'Come here to see what you have left everywhere in one place, to be warned before a balance runs out, or to have sites send you events through subetha.',
    more: [
      'Sharing gives devicebasedauth.org a read-only service credential for the sites you tick. With it, devicebasedauth.org reads each site’s summary of your account there (balance, amount held, spending, caps and status) and shows it here. It cannot spend, move or change anything on those sites. A site can answer only once your account there is linked to this devicebasedauth.org account: use “Open site to link your DBA account”.',
      'The credential lasts 30 days and renews automatically while you use this page. Stopping sharing revokes it at once. You can see it, and revoke it, among your credentials too.',
      h('p', {}, 'Read more in ', h('a', { href: '/docs/joined.html' }, 'Joined accounts'), ', ', h('a', { href: '/docs/concepts/service-credential.html' }, 'Service credential'), ' and ', h('a', { href: '/docs/concepts/site-event.html' }, 'Site event'), '; prices are on the ', h('a', { href: '/pricing.html' }, 'pricing'), ' page.')
    ]
  });
}

const LINKED_BILLING = vendorTrip('dba-claude-billing');

/** On load after Anthropic's consent page: save the connection. Returns true when the address held such a return. */
export async function finishClaudeBilling() {
  const back = LINKED_BILLING.take('#sites');
  if (!back) return false;
  if (back.refused) { flash('warn', `Anthropic did not link your Claude organization (${back.refused}). Nothing was changed.`); return true; }
  try {
    const linked = await api('/api/v1/claude/linked-billing/finish', { method: 'POST', body: back.body });
    flash('success', `Claude requests can now be billed to your Claude organization${linked.organization_id ? ` ${linked.organization_id}` : ''}.`);
  } catch (error) { flashError(error); }
  return true;
}

/** Claude Linked billing status and controls on the Sites page (AN7, flag anthropic_linked_billing). */
function claudeLinkedCard(info, feedback) {
  const actions = h('div', { class: 'actions' });
  if (info.require_zdr) {
    actions.append(h('a', { href: '#links' }, 'Use an Anthropic workload link instead'));
  } else if (!info.connected) {
    actions.append(withHelp(h('button', { type: 'button', disabled: !info.configured, onclick: async event => {
      await busy(event.currentTarget.closest('.actions'), async () => {
        try {
          LINKED_BILLING.begin(await api('/api/v1/claude/linked-billing/start', { method: 'POST', body: {} }));
        } catch (error) { reveal(feedback, errorBox(error)); }
      });
    } }, 'Link your Claude organization'), [`Takes you to Anthropic to approve. Afterwards, Claude requests you make through devicebasedauth.org are billed to that Claude organization and run under devicebasedauth.org’s data-retention terms (below). The organization is also added to your linked identities. Costs ${money(state.config.prices.trust_change)} when the link completes.`, info.configured ? '' : ' Not set up on this server, so it cannot be used yet.']));
  } else {
    actions.append(
      withHelp(h('button', { type: 'button', class: 'secondary', onclick: async event => {
        await busy(event.currentTarget.closest('.actions'), async () => {
          try { await api('/api/v1/claude/linked-billing/check', { method: 'POST', body: {} }); flash('success', 'Claude Linked billing checked.'); await render(); } catch (error) { reveal(feedback, errorBox(error)); }
        });
      } }, 'Check status'), 'Asks Anthropic whether the connection still works and updates the status above. Use it after fixing a problem it reported.'),
      withHelp(h('button', { type: 'button', class: 'secondary', onclick: async event => {
        await busy(event.currentTarget.closest('.actions'), async () => {
          try { await api('/api/v1/claude/linked-billing', { method: 'DELETE' }); flash('success', 'Claude Linked billing disconnected.'); await render(); } catch (error) { reveal(feedback, errorBox(error)); }
        });
      } }, 'Disconnect'), 'Ends the connection at once and revokes devicebasedauth.org’s access at Anthropic. Claude requests can no longer be billed to your Claude organization until you link it again (and pay to link again).')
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
  const inputs = data.sites.map(site => labeled(site.site, h('input', { name: site.site, type: 'number', min: 0, step: 1, placeholder: 'Off', value: data.thresholds?.[site.site] ?? '' }),
    `Get a notice when the ${site.site} balance falls below this many µ$ (1,000,000 µ$ is $1). Leave empty for no alert on this site.`));
  const form = h('form', { class: 'card stack', id: 'joined-thresholds' }, h('h2', {}, 'Low-balance alerts'),
    h('p', { class: 'muted small' }, `Each hourly cache check costs ${money(state.config.prices.joined_read)}; email notices cost ${money(state.config.prices.notice)} when enabled. No sibling is refreshed. Leave a threshold empty to turn it off. Checks pause when the DBA balance cannot pay or sharing expires.`),
    data.alerts_paused ? notice('warn', 'Alert checks paused for insufficient balance. Add credit and save the thresholds to resume.') : null,
    ...inputs, withHelp(h('button', { type: 'submit' }, 'Save alert thresholds (µ$)'),
      `Saves these thresholds. While any is set, devicebasedauth.org checks the last balances it read every hour, for ${money(state.config.prices.joined_read)} a check, and sends one notice each time a balance drops below its threshold. Empty them all and save to stop the checks.`));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const thresholds = {};
      for (const input of form.querySelectorAll('input')) if (input.value !== '') thresholds[input.name] = Number(input.value);
      try { await api('/api/v1/joined', { method: 'PATCH', body: { thresholds } }); flash('success', 'Low-balance alert thresholds saved.'); } catch (error) { reveal(feedback, errorBox(error)); }
    });
  });
  return form;
}
