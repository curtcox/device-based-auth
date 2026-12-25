/**
 * Accounts that may act for a site (src/api/audience-delegate.js): the owner's side in each site's
 * panel, and the sites this account was asked to act for, on the Audiences page.
 */
import { api } from './api.js';
import { h, usd, date, field } from './html.js';
import { withHelp, labeled } from './help.js';
import { state, enc, flash, errorBox, confirmButton, busy, refreshStrip, render, reveal } from './dashboard.js';

const pathOf = name => `/api/v1/audience-delegates/${enc(name)}`;
/** Each account is told four times: when it is asked for, accepted, started and ended. */
const NOTICES = 8;
const askPrice = () => state.config.prices.audience + NOTICES * state.config.prices.notice;
const done = async text => { await refreshStrip(); await render(); flash('success', text); };
const LIVE = ['asked', 'waiting', 'active'];

const endButton = (name, { label, question, help, said }) =>
  confirmButton(label, question, async () => { await api(pathOf(name), { method: 'DELETE' }); await done(said); }, { help });

const OWNERS = {
  asked: d => `You asked ${d.account}. It can accept until ${date(d.expires_at)}, and may act 7 days after it does.`,
  waiting: d => `${d.account} accepted. It may act for ${d.name} from ${date(d.since)}.`,
  active: d => `${d.account} may act for ${d.name}, since ${date(d.since)}.`
};

function askForm(name) {
  const out = h('div', { 'aria-live': 'polite' });
  const form = h('form', { class: 'stack delegate-form' },
    labeled('Account that may act for this site', h('input', { name: 'delegate', required: true, placeholder: 'acct_…', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' }),
      'The devicebasedauth.org account id of the other account, shown on its Account page. Use this when your server should work from another account of yours. Only one account can be named.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Ask for ${usd(askPrice())}`),
      `Asks that account to accept. 7 days after it does, it may ask for online decisions for ${name}, bind circles and send its events, and it pays for what it asks. It cannot change the site’s settings. You are both told at each step, and either of you can end it at once. Charges ${usd(askPrice())}.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const { delegate } = await api(pathOf(name), { method: 'POST', body: { account: field(form, 'delegate') } });
        await done(`Asked ${delegate.account} to act for ${name}. Accept it there, on the Audiences page.`);
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [form, out];
}

/** In the panel of a site this account owns: who may act for it, or the form to name an account. */
export function siteDelegate(name, items) {
  const d = items.find(item => item.name === name && item.owner === state.accountInfo.account);
  const body = d && LIVE.includes(d.state)
    ? [h('p', {}, OWNERS[d.state](d)), endButton(name, {
      label: 'Stop', question: `Stop ${d.account} acting for ${name}?`, said: `${d.account} does not act for ${name}.`,
      help: d.state === 'active' ? 'Takes effect at once: requests that account’s servers make for this site are refused. To name an account again takes another 7 days.' : 'Ends this before it starts. What you paid is not returned.'
    })]
    : [d ? h('p', { class: 'muted small' }, `The last one ended (${d.state}). An account can be named again from ${date(d.again_at)}.`) : null, ...askForm(name)];
  return h('details', { class: 'site-delegate', open: Boolean(d && LIVE.includes(d.state)) }, h('summary', {}, 'Another account that may act for this site'), body);
}

const THEIRS = {
  asked: d => `${d.owner} owns this site and asks your account to act for it. You can accept until ${date(d.expires_at)}.`,
  waiting: d => `You accepted. Your account may act for it from ${date(d.since)}.`,
  active: d => `Your account may act for it, since ${date(d.since)}. ${d.owner} owns it.`
};

function acceptButton(d) {
  const out = h('div', { 'aria-live': 'polite' });
  const button = h('button', { type: 'button', dataset: { action: 'accept-delegate' } }, 'Accept');
  const box = h('div', { class: 'actions' }, withHelp(button,
    `7 days from now, your API keys and devices that can ask for online decisions can ask for ${d.name}’s too, and your account pays for each. Accept only if you know who owns ${d.owner}. You can end it at any time. Free.`));
  button.addEventListener('click', () => busy(box, async () => {
    try {
      const { delegate } = await api(`${pathOf(d.name)}/accept`, { method: 'POST' });
      await done(`Accepted. Your account may act for ${d.name} from ${date(delegate.since)}.`);
    } catch (error) { reveal(out, errorBox(error)); }
  }));
  return [box, out];
}

/** The sites this account was asked to act for, or null when there are none. */
export function delegatedSites(items) {
  const mine = items.filter(d => d.account === state.accountInfo.account && LIVE.includes(d.state));
  if (!mine.length) return null;
  return h('section', { id: 'delegated-sites' }, h('h2', {}, 'Sites you may act for'), mine.map(d => h('div', { class: 'panel', dataset: { delegated: d.name } },
    h('h3', {}, d.name), h('p', {}, THEIRS[d.state](d)), d.state === 'asked' ? acceptButton(d) : null,
    endButton(d.name, d.state === 'asked'
      ? { label: 'Decline', question: `Decline to act for ${d.name}?`, said: `Declined to act for ${d.name}.`, help: 'Its owner is told, and can ask nobody for 7 days. Nothing changes for your account.' }
      : { label: 'Stop acting for it', question: `Stop acting for ${d.name}?`, said: `Your account does not act for ${d.name}.`, help: 'Takes effect at once: requests your servers make for this site are refused. Its owner is told.' }))));
}
