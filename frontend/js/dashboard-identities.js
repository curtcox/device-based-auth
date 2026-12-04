/**
 * Linked accounts on the Account page (STATUS B17 VX7; B12 GH2, B15 MS3, B16 GO3): the owner's
 * GitHub, Microsoft and Google identities, which org requirements, group gates and sites'
 * `sub_<provider>` claims read. "Link" starts the vendor's sign-in through DBA's operator app
 * (`POST /api/v1/identities/link`); the vendor sends the browser back to /app.html with
 * `?code&state`, and finishVendorLink posts them to `/identities/link/finish`. The server binds the
 * state to this account; this page also keeps it in sessionStorage so it only ever finishes a
 * sign-in it started itself. Display names come from the vendor and are rendered as text only.
 */
import { api } from './api.js';
import { h, $, replace, date, table } from './html.js';
import { enc, flash, errorBox, confirmButton, render } from './dashboard.js';

export const LINKABLE = Object.freeze({ github: 'GitHub', microsoft: 'Microsoft', google: 'Google', anthropic: 'Claude', openai: 'ChatGPT' });
const PENDING = 'dba-identity-link';

const label = i => i.display?.login ?? i.display?.upn ?? i.display?.email ?? i.subject;
const where = i => i.provider === 'microsoft' ? `tenant ${i.instance}` : i.instance;

function remember(value) { try { value ? sessionStorage.setItem(PENDING, value) : sessionStorage.removeItem(PENDING); } catch { /* private mode: the server's state check still holds */ } }
function pending() { try { return sessionStorage.getItem(PENDING); } catch { return null; } }

async function startLink(provider, out) {
  try {
    const started = await api('/api/v1/identities/link', { method: 'POST', body: { provider } });
    remember(started.state);
    location.assign(started.authorize_url);
  } catch (error) { out.replaceChildren(errorBox(error)); }
}

/**
 * On load after a vendor sign-in: finish the link this browser started, strip `code` and `state`
 * from the address, and open the Account page. Returns true when the address held such a return.
 */
export async function finishVendorLink() {
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  if (!state || state !== pending() || !(params.has('code') || params.has('error'))) return false;
  remember(null);
  history.replaceState(null, '', `${location.pathname}#account`);
  if (!params.has('code')) { flash('warn', `The vendor sign-in did not finish (${params.get('error_description') || params.get('error')}). Nothing was linked.`); return true; }
  try {
    const { identity, created } = await api('/api/v1/identities/link/finish', { method: 'POST', body: { state, code: params.get('code') } });
    flash('success', `${created ? 'Linked' : 'Refreshed'} ${LINKABLE[identity.provider] ?? identity.provider} ${label(identity)}.`);
  } catch (error) { replace($('#flash'), errorBox(error)); }
  return true;
}

/** The Linked accounts section: the list with Unlink, and a Link button per vendor. */
export async function identitiesSection() {
  let items;
  try { ({ items } = await api('/api/v1/identities')); } catch (error) { return errorBox(error); }
  const out = h('div', { role: 'status' });
  return h('div', { class: 'stack', id: 'linked-accounts' },
    h('p', { class: 'muted small' }, 'Link the accounts you sign in with at GitHub, Microsoft, Google, Claude or ChatGPT. Group gates, organisation requirements in grants, and sites that ask who you are there use them. Linking is free; DBA keeps no token from the sign-in.'),
    items.length ? table(['Account', 'Where', 'Linked', ''], items.map(i => [
      [h('strong', {}, LINKABLE[i.provider] ?? i.provider), ' ', label(i)],
      h('span', { class: 'small mono' }, where(i)),
      date(i.linked_at),
      confirmButton('Unlink', `Unlink ${LINKABLE[i.provider] ?? i.provider} ${label(i)}? Group memberships and credentials that rely on it stop working.`, async () => {
        await api(`/api/v1/identities/${enc(i.id)}`, { method: 'DELETE' });
        flash('success', `Unlinked ${label(i)}.`); await render();
      })
    ])) : h('p', { class: 'muted' }, 'No linked accounts yet.'),
    h('div', { class: 'actions' }, Object.entries(LINKABLE).map(([provider, name]) =>
      h('button', { type: 'button', class: 'secondary small', onclick: () => startLink(provider, out) }, `Link ${name}`))),
    out);
}
