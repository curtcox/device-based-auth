/**
 * Trusted sign-in issuers on the Account page (^issuers-page; todo/anthropic_integration.md §10):
 * the Claude organizations and identity providers that may reconnect AI clients this account
 * already connected, without a consent screen. The page a "Sign-in issuer trusted" notice opens.
 */
import { api } from './api.js';
import { h, date, replace, table } from './html.js';
import { enc, flash, errorBox, confirmButton, render, reveal } from './dashboard.js';
import { hint, describe, labeled } from './help.js';

const KIND = { claude: 'A Claude organization', idp: 'An identity provider' };

/** Trust another issuer: the field an administrator fills in by hand when Claude's Connect button is not used. */
function trustForm() {
  const out = h('div', { role: 'status' });
  const issuer = h('input', { type: 'url', name: 'issuer', required: true, maxlength: 300, spellcheck: 'false', placeholder: 'https://identity.anthropic.com/issuers/…' });
  const button = h('button', { type: 'submit', class: 'secondary' }, 'Trust this issuer');
  const help = hint(h('strong', {}, 'Trust this issuer'), ': from then on it can reconnect the AI clients you connected here, without asking you. Paid once, as a trust change, and it needs a recent sign-in. Only do this for an organization or identity provider you run or belong to.');
  describe(button, help);
  const form = h('form', { class: 'stack', id: 'trust-issuer' },
    labeled('Issuer URL', issuer, 'The address the issuer signs with, in full. Claude shows it as “Issuer URL” in an organization’s auto-connect setup; an identity provider lists it among its settings. Leave it empty if you pressed Connect in Claude: that adds it for you.'),
    h('div', { class: 'actions' }, button), h('p', { class: 'small' }, help), out);
  form.addEventListener('submit', async event => {
    event.preventDefault(); replace(out); button.disabled = true;
    try {
      const added = await api('/api/v1/assertion-issuers', { method: 'POST', body: { issuer: issuer.value.trim() } });
      flash('success', added.created ? `${added.issuer} is trusted now.` : `${added.issuer} was trusted already.`);
      await render();
    } catch (error) { button.disabled = false; reveal(out, errorBox(error)); }
  });
  return form;
}

/** The Trusted sign-in issuers section. */
export async function issuersSection() {
  let items;
  try { ({ items } = await api('/api/v1/assertion-issuers')); } catch (error) { return errorBox(error); }
  const stopHelp = hint(h('strong', {}, 'Stop trusting'), ': at once, it can no longer reconnect your AI clients. A client it connected keeps its access for up to 15 minutes, and clients you connected yourself stay connected. It needs a recent sign-in; trusting it again is paid again.');
  return h('div', { class: 'stack', id: 'trusted-issuers' },
    h('p', { class: 'muted small' }, 'An issuer here can sign in to this account for AI clients that you already connected, as long as it names your verified email address. That is how “auto-connect” in Claude works: nobody sees a consent screen again. It cannot connect anything new or change your account.'),
    items.length ? table(['Issuer', ''], items.map(i => [
      [h('span', { class: 'mono small' }, i.issuer), h('div', { class: 'muted small' }, `${KIND[i.kind] ?? i.kind}, trusted since ${date(i.created_at)}`)],
      confirmButton('Stop trusting', `Stop trusting ${i.issuer}? AI clients it reconnects for you will ask you again.`, async () => {
        await api(`/api/v1/assertion-issuers/${enc(i.id)}`, { method: 'DELETE' });
        flash('success', `${i.issuer} is no longer trusted.`); await render();
      }, { describedBy: stopHelp })
    ])) : h('p', { class: 'muted' }, 'No issuer is trusted. Nothing can reconnect AI clients without asking you.'),
    items.length ? h('p', { class: 'small' }, stopHelp) : null,
    h('h3', {}, 'Trust another issuer'), trustForm());
}
