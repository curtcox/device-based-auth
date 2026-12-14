/**
 * Address lists page (task B10 N9, done/network_constraints.md §4): the account's named lists of
 * address ranges that grants name in net.client.addresses.lists. Create, edit (replace the ranges)
 * and delete; before a delete or an edit, the live credentials naming the list are shown, since
 * changing it changes where each of them works. A list can instead belong to a site the account
 * owns (an audience list, plan §4): that site's credentials, whoever holds them, may name it.
 */
import { api } from './api.js';
import { h, replace, date, copyButton, table, field, splitList, money, num } from './html.js';
import { enc, flash, errorBox, confirmButton, busy, render, state } from './dashboard.js';

/** Ranges from a textarea: one per line or comma-separated, `#` starts a comment. */
export function rangesFrom(text) {
  return splitList(String(text || '').split('\n').map(line => line.replace(/#.*$/, '')).join('\n'));
}

const grantEntry = list => JSON.stringify({ net: { client: { addresses: { lists: [{ id: list.id, uri: list.uri }] } } } });

function usedBy(list) {
  if (!list.used_by.length) return h('p', { class: 'muted small', id: 'list-used-by' }, 'No live credential names this list.');
  return h('div', { id: 'list-used-by' },
    h('p', {}, `${list.used_by.length} live credential${list.used_by.length === 1 ? ' names' : 's name'} this list. Changing it changes where they work; deleting it stops them working through it.`),
    table(['Credential', 'Sites', 'Expires'], list.used_by.map(c => [h('a', { href: `#credential/${enc(c.cid)}`, class: 'mono small' }, c.cid), c.aud.join(', '), date(c.exp * 1000)])));
}

/** One list: its ranges in an editor, who uses it, and delete. */
async function listView(id) {
  const list = await api(`/api/v1/address-lists/${enc(id)}`);
  const result = h('div', { id: 'list-result' });
  const form = h('form', { class: 'stack', id: 'list-edit-form' },
    h('label', {}, 'Name', h('input', { name: 'name', value: list.name, maxlength: 80, required: true })),
    h('label', {}, 'Address ranges', h('span', { class: 'hint' }, ' — CIDRs, one per line; # starts a comment'), h('textarea', { name: 'cidrs', rows: 10, spellcheck: 'false' }, list.cidrs.join('\n'))),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, 'Save ranges'), h('span', { class: 'muted small' }, `Costs ${money(state.config.prices.address_list)} per started 1,000 ranges, plus a little for each day it extends the list's published life. Needs a recent sign-in.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const saved = await api(`/api/v1/address-lists/${enc(id)}`, { method: 'PUT', body: { name: field(form, 'name'), cidrs: rangesFrom(field(form, 'cidrs')) } });
        flash('success', `Saved ${saved.name}: ${num(saved.count)} ranges, version ${saved.ver}, for ${money(saved.cost_microdollars)}. Verifiers see it within a minute or so.`);
        await render();
      } catch (error) { replace(result, errorBox(error)); }
    });
  });
  return [
    h('p', {}, h('a', { href: '#networks' }, '← Address lists')),
    h('h1', { id: 'address-list' }, list.name),
    h('p', { class: 'muted small' }, h('span', { class: 'mono' }, list.id), ` · version ${list.ver} · ${num(list.count)} ranges · changed ${date(list.updated_at)}`),
    list.audience ? h('p', { id: 'list-audience' }, 'Belongs to ', h('strong', {}, list.audience), ': any credential for it may name this list, in grants whose actions are all ', h('code', {}, `${list.namespace}:…`), '.') : null,
    h('p', { class: 'hint' }, 'This list of addresses is visible to the sites you use it with: anyone holding a credential that names it can read it.'),
    h('div', { class: 'actions' }, copyButton('Copy grant entry', () => grantEntry(list), { id: 'copy-list-entry' }), h('code', { class: 'small' }, list.uri)),
    usedBy(list),
    result, form,
    h('h2', {}, 'Delete'),
    h('p', { class: 'muted small' }, 'Deleting publishes a tombstone: every grant naming the list stops matching its addresses within a minute or so.'),
    confirmButton('Delete list', list.used_by.length ? `Delete “${list.name}”? ${list.used_by.length} live credential(s) named above stop working through it.` : `Delete “${list.name}”?`, async () => {
      await api(`/api/v1/address-lists/${enc(id)}`, { method: 'DELETE' });
      flash('success', `Deleted ${list.name}.`);
      location.hash = '#networks';
    })
  ];
}

/** The sites this account owns (GET /api/v1/audiences?mine=1); none when it cannot be read. */
async function ownedAudiences() {
  try { return (await api('/api/v1/audiences?mine=1')).items.filter(a => !a.first_party); } catch { return []; }
}

function createForm(sites) {
  const result = h('div', { id: 'new-list-result' });
  const owner = sites.length ? h('label', {}, 'Belongs to', h('span', { class: 'hint' }, ' — your account, or a site you own: then credentials for that site can use it, in grants with only that site\'s actions'),
    h('select', { name: 'audience' }, h('option', { value: '' }, 'This account'), ...sites.map(a => h('option', { value: a.name }, a.name)))) : null;
  const form = h('form', { class: 'stack', id: 'list-create-form' },
    h('label', {}, 'Name', h('input', { name: 'name', placeholder: 'Office', maxlength: 80, required: true })),
    owner,
    h('label', {}, 'Address ranges', h('span', { class: 'hint' }, ' — CIDRs, one per line'), h('textarea', { name: 'cidrs', rows: 4, spellcheck: 'false', placeholder: '203.0.113.0/24\n2001:db8::/32', required: true })),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, 'Create list'), h('span', { class: 'muted small' }, `${money(state.config.prices.address_list)} per started 1,000 ranges, plus its published life.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const audience = owner ? field(form, 'audience') : '';
        const created = await api('/api/v1/address-lists', { method: 'POST', body: { name: field(form, 'name'), cidrs: rangesFrom(field(form, 'cidrs')), ...(audience ? { audience } : {}) } });
        flash('success', `Created ${created.name} (${created.id}) for ${money(created.cost_microdollars)}.`);
        location.hash = `#networks/${created.id}`;
      } catch (error) { replace(result, errorBox(error)); }
    });
  });
  return [result, form];
}

/** The page: every list, or one list when the route names it (#networks/adl_…). */
export async function networksView(id) {
  if (id) return listView(id);
  const [data, sites] = await Promise.all([api('/api/v1/address-lists'), ownedAudiences()]);
  return [
    h('h1', { id: 'networks' }, 'Address lists'),
    h('p', { class: 'muted' }, 'Named lists of address ranges. A grant that names a list works only from addresses in it, and stays in step when you change the list, without reissuing credentials. Test from a machine with ', h('code', {}, 'dba net test'), '.'),
    data.items.length
      ? table(['Name', 'Belongs to', 'Ranges', 'Version', 'Changed', ''], data.items.map(l => [h('a', { href: `#networks/${enc(l.id)}` }, l.name), l.audience ?? 'This account', num(l.count), String(l.ver), date(l.updated_at), h('span', { class: 'mono small' }, l.id)]), { id: 'address-lists' })
      : h('p', { class: 'muted' }, 'No address lists yet.'),
    h('h2', {}, 'Create a list'), createForm(sites)
  ];
}
