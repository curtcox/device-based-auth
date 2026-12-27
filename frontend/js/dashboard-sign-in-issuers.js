/**
 * Sign-in issuers on the Account page (src/api/assertion-issuers.js): the organizations whose
 * identity provider may connect this account's AI clients without a consent screen each time.
 */
import { api } from './api.js';
import { h, date, table, field, money } from './html.js';
import { enc, done, errorBox, confirmButton, onSubmit, state } from './dashboard.js';
import { labeled, withHelp } from './help.js';

const PATH = '/api/v1/assertion-issuers';
const KINDS = { claude: 'Claude', idp: 'Identity provider' };

/** The issuers this account trusts, and the form that adds one. */
export async function signInIssuersSection() {
  let items;
  try { ({ items } = await api(PATH)); } catch (error) { return errorBox(error); }
  const form = h('form', { class: 'stack', id: 'issuer-form' },
    labeled('Issuer', h('input', { name: 'issuer', type: 'url', required: true, maxlength: 300, spellcheck: 'false', placeholder: 'https://identity.anthropic.com/issuers/…' }),
      'The address in the "iss" of its tokens, exactly as written there. Claude shows its own in the organization\'s Enterprise Managed Auth settings; for your own identity provider, use its issuer address.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Trust issuer'), [h('strong', {}, 'Lets it connect your AI clients without asking you. '),
      `It can do so only for clients and sites you connected once already, and only for this account's verified email address. An issuer can be trusted by one account. Costs ${money(state.config.prices.trust_change)}. You get a security notice. Needs a recent sign-in.`])));
  return h('div', { class: 'stack', id: 'sign-in-issuers' },
    h('p', { class: 'muted small' }, 'If your organization signs you in to Claude or another AI client, that sign-in can also reconnect the client here. Leave this empty unless your organization\'s administrator set it up.'),
    items.length ? table(['Issuer', 'Kind', 'Added', ''], items.map(i => [
      h('span', { class: 'mono small' }, i.issuer), KINDS[i.kind] ?? i.kind, date(i.created_at),
      confirmButton('Stop trusting', `Stop trusting ${i.issuer}?`, async () => {
        await api(`${PATH}/${enc(i.id)}`, { method: 'DELETE' });
        await done(`${i.issuer} is no longer trusted.`);
      }, { help: 'Its tokens are refused from now on. Clients it connected keep working until their access ends, within 15 minutes; then they ask you for consent. Free. You can add it again. Needs a recent sign-in.' })
    ])) : h('p', { class: 'muted' }, 'No sign-in issuers.'),
    onSubmit(form, h('div', { id: 'issuer-result' }), async () => {
      const added = await api(PATH, { method: 'POST', body: { issuer: field(form, 'issuer') } });
      await done(added.created ? `${added.issuer} is trusted, for ${money(added.cost_microdollars)}.` : `${added.issuer} was already trusted.`);
    }));
}
