import { api } from './api.js';
import { h, replace, money, field, notice } from './html.js';
import { labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';

/** App budgets and the cost of checking them are part of the owner's approval. */
export function appApproval(info) {
  if (!info.manifest) return null;
  const balances = h('div', { id: 'app-balances' });
  const load = h('button', { type: 'button', class: 'secondary small', onclick: async () => {
    load.disabled = true;
    try {
      const joined = await api('/api/v1/joined');
      replace(balances, info.manifest.grants.map(grant => {
        const site = joined.sites.find(site => site.site === grant.aud);
        return h('p', {}, h('strong', {}, grant.aud), ': ', site?.joined ? `${money(site.balance_microdollars)}${site.stale ? ' (stale)' : ''}; ${site.balance_microdollars >= grant.budget_usd_per_month * 1e6 ? 'covers' : 'below'} the requested site budget` : 'not linked or sharing unavailable', ' · ', h('a', { href: site?.link_url || site?.links?.dashboard || '/app.html#sites', target: '_blank', rel: 'noopener' }, site?.joined ? 'Manage account' : 'Link account'));
      }));
    } catch (error) { replace(balances, errorNotice(error)); }
    finally { load.disabled = false; }
  } }, `Show linked balances (${money(info.joined_read_price_microdollars)} plus uncached site reads)`);
  return h('section', { class: 'stack', id: 'app-approval' },
    h('h3', {}, info.manifest.name), h('p', { class: 'mono' }, info.app.origin), h('p', {}, info.manifest.purpose),
    h('p', {}, 'This approval creates one credential for every listed site. Enable ', h('a', { href: '/app.html#sites', target: '_blank', rel: 'noopener' }, 'joined balance sharing'), ' for those sites first.'),
    withHelp(load, `Reads your current balance at each listed site, to see whether it covers the budget the app asks for there. Charges ${money(info.joined_read_price_microdollars)} to your devicebasedauth.org balance, plus each site's read price when its balance is not cached. Optional: approving does not need it.`),
    balances,
    info.manifest.grants.map((grant, i) => labeled(`${grant.aud} monthly budget ($)`, h('input', { name: `app_site_budget_${i}`, type: 'number', min: '0', max: String(grant.budget_usd_per_month), step: '0.000001', value: String(grant.budget_usd_per_month), required: true }),
      `The most the app may spend at ${grant.aud} in a month, in dollars. It goes into the credential for ${grant.aud} to enforce. You can lower it, not raise it above the $${grant.budget_usd_per_month} the app asked for.`)),
    labeled('Combined monthly budget ($)', h('input', { name: 'app_budget', type: 'number', min: '0', max: String(info.manifest.budget_usd_per_month), step: '0.000001', value: String(info.manifest.budget_usd_per_month), required: true }),
      `The most the app may spend across all the listed sites together in a month, up to the $${info.manifest.budget_usd_per_month} it asked for. It is checked on the schedule below, not at each payment, so spending can pass it between checks.`),
    labeled('Check the combined budget', h('select', { name: 'app_budget_interval' }, h('option', { value: '3600', selected: info.budget_check_interval_seconds === 3600 }, 'Every hour'), h('option', { value: '86400', selected: info.budget_check_interval_seconds === 86400 }, 'Every day')),
      'How often the app’s spending is added up against the combined budget. Hourly catches overspending sooner but runs 24 times as many checks, each charged (see the costs below).'),
    labeled('When the combined budget is reached', h('select', { name: 'app_budget_action' }, h('option', { value: 'revoke' }, 'Revoke the app credential'), h('option', { value: 'unconfirm' }, 'Pause confirmation until next month (requires a gate below)')),
      'Revoking stops the app on every site for good: it must ask for a new credential, and you approve again. Pausing stops it until the next month, but only with a confirmation gate chosen below, and confirmations it already holds stay valid offline until they expire.'),
    notice('warn', `The combined limit is a delayed check, not a shared wallet. Spending can exceed it between checks or while a site is unavailable. Each check costs ${money(info.budget_check_price_microdollars)} from DBA plus the sites’ normal read prices. Hashbin charges 1¢ per check: about $0.30 per 30 days for daily checks, or $7.20 for hourly checks. Checking costs are outside the app’s allowance. The first check is included in the approval price; checks continue until expiry, revocation, or a pause for missing funds or sharing. Pausing confirmation leaves offline confirmations valid until they expire.`));
}

/** Lower each site's caveat along with the overall budget; the issuer enforces narrowing again. */
export function readAppApproval(form, info, grants) {
  if (!info.manifest) return {};
  const narrowed = structuredClone(grants || info.grants);
  for (const [i, site] of info.manifest.grants.entries()) {
    const cap = Number(field(form, `app_site_budget_${i}`));
    for (const grant of narrowed) if (grant.actions.some(action => action.split(':')[0] === site.actions[0].split(':')[0])) grant.limits = { ...grant.limits, spend_usd_per_month: Math.min(grant.limits?.spend_usd_per_month ?? cap, cap) };
  }
  if (field(form, 'app_budget_action') === 'unconfirm' && !form.elements.confirm_on?.checked) throw new Error('Choose a confirmation gate below, or choose revocation for this app budget.');
  return { grants: narrowed, budget_usd_per_month: Number(field(form, 'app_budget')), app_budget_action: field(form, 'app_budget_action'), app_budget_interval_seconds: Number(field(form, 'app_budget_interval')) };
}
