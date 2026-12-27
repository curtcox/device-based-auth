/**
 * Address lists page (task B10 N9, done/network_constraints.md §4): the account's named lists of
 * address ranges that grants name in net.client.addresses.lists. Create, edit (replace the ranges)
 * and delete; before a delete or an edit, the live credentials naming the list are shown, since
 * changing it changes where each of them works. A list can instead belong to a site the account
 * owns (an audience list, plan §4): that site's credentials, whoever holds them, may name it.
 */
import { api } from './api.js';
import { h, date, copyButton, table, field, splitList, money, num } from './html.js';
import { enc, flash, errorBox, confirmButton, busy, render, state, reveal, goTo } from './dashboard.js';
import { pageIntro, labeled, withHelp } from './help.js';

// A new or changed list is prepaid for 13 months (395 days) of publishing (plan §11).
export const LIST_LIFE_DAYS = 395;
const priceHelp = () => `${money(state.config.prices.address_list)} per started 1,000 ranges, plus ${money(state.config.prices.address_list_day)} for each day it adds to the list's prepaid published life (13 months from the change; a new list of up to 1,000 ranges costs about ${money(state.config.prices.address_list + LIST_LIFE_DAYS * state.config.prices.address_list_day)})`;
const RANGES_HELP = 'CIDR ranges, one per line (or comma-separated), such as 203.0.113.0/24 or 2001:db8::/32. A # starts a comment.';
const LOCKOUT = 'If the dashboard network rule or a sign-in rule on the Gates page names this list, it cannot be changed: take it out of the rule first.';

/** Ranges from a textarea: one per line or comma-separated, `#` starts a comment. */
function rangesFrom(text) {
  return splitList(String(text || '').split('\n').map(line => line.replace(/#.*$/, '')).join('\n'));
}

const grantEntry = list => JSON.stringify({ net: { client: { addresses: { lists: [{ id: list.id, uri: list.uri }] } } } });

/** The live credentials naming a list, which decides `where` (or when) they work. */
export function usedBy(list, decides = 'where') {
  if (!list.used_by.length) return h('p', { class: 'muted small', id: 'list-used-by' }, 'No live credential names this list.');
  return h('div', { id: 'list-used-by' },
    h('p', {}, `${list.used_by.length} live credential${list.used_by.length === 1 ? ' names' : 's name'} this list. Changing it changes ${decides} they work; deleting it stops them working through it.`),
    table(['Credential', 'Sites', 'Expires'], list.used_by.map(c => [h('a', { href: `#credential/${enc(c.cid)}`, class: 'mono small' }, c.cid), c.aud.join(', '), date(c.exp * 1000)])));
}

/** One list: its ranges in an editor, who uses it, and delete. */
async function listView(id) {
  const list = await api(`/api/v1/address-lists/${enc(id)}`);
  const result = h('div', { id: 'list-result' });
  const form = h('form', { class: 'stack', id: 'list-edit-form' },
    labeled('Name', h('input', { name: 'name', value: list.name, maxlength: 80, required: true }), 'Your name for the list. Grants name it by id, so renaming changes nothing for them.'),
    labeled('Address ranges', h('textarea', { name: 'cidrs', rows: 10, spellcheck: 'false' }, list.cidrs.join('\n')), `${RANGES_HELP} Saving replaces every range in the list.`),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save ranges'), [h('strong', {}, 'Changes where every credential naming this list works, without reissuing them: '),
      `added ranges let them in from there, removed ones refuse them, within a minute or so. Costs ${priceHelp()}. ${LOCKOUT} Needs a recent sign-in.`])));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const saved = await api(`/api/v1/address-lists/${enc(id)}`, { method: 'PUT', body: { name: field(form, 'name'), cidrs: rangesFrom(field(form, 'cidrs')) } });
        // Redraw first: once the page says it is saved, nothing replaces what is opened next.
        await render();
        flash('success', `Saved ${saved.name}: ${num(saved.count)} ranges, version ${saved.ver}, for ${money(saved.cost_microdollars)}. Verifiers see it within a minute or so.`);
      } catch (error) { reveal(result, errorBox(error)); }
    });
  });
  return [
    h('p', {}, h('a', { href: '#networks' }, '← Address lists')),
    h('h1', { id: 'address-list' }, list.name),
    pageIntro({
      what: 'One address list: change its ranges, see which live credentials name it, copy the entry that names it in a grant, or delete it.',
      why: 'Come here when the places a group of credentials should work from change (a new office, a new cloud region), so they follow without being reissued.',
      more: h('p', {}, 'Verifiers fetch the signed, published copy of the list, so they see a change within a minute or so. Read more in ', h('a', { href: '/docs/concepts/address-list.html' }, 'Address list'), ' and ', h('a', { href: '/docs/networks.html#lists' }, 'Networks'), '.')
    }),
    h('p', { class: 'muted small' }, h('span', { class: 'mono' }, list.id), ` · version ${list.ver} · ${num(list.count)} ranges · changed ${date(list.updated_at)}`),
    list.audience ? h('p', { id: 'list-audience' }, 'Belongs to ', h('strong', {}, list.audience), ': any credential for it may name this list, in grants whose actions are all ', h('code', {}, `${list.namespace}:…`), '.') : null,
    h('p', { class: 'hint' }, 'This list of addresses is visible to the sites you use it with: anyone holding a credential that names it can read it.'),
    h('div', { class: 'actions' }, withHelp(copyButton('Copy grant entry', () => grantEntry(list), { id: 'copy-list-entry' }), 'Copies the net entry to paste into a grant, so a credential works only from this list\'s addresses.'), h('code', { class: 'small' }, list.uri)),
    usedBy(list),
    result, form,
    h('h2', {}, 'Delete'),
    h('p', { class: 'muted small' }, 'Deleting publishes a tombstone: every grant naming the list stops matching its addresses within a minute or so.'),
    confirmButton('Delete list', list.used_by.length ? `Delete “${list.name}”? ${list.used_by.length} live credential(s) named above stop working through it.` : `Delete “${list.name}”?`, async () => {
      await api(`/api/v1/address-lists/${enc(id)}`, { method: 'DELETE' });
      goTo('#networks', `Deleted ${list.name}.`);
    }, { help: [h('strong', {}, 'Cannot be undone. '), `Every credential naming the list stops working through its addresses${list.used_by.length ? ` (${list.used_by.length} live now, listed above)` : ''}. If the dashboard network rule or a sign-in rule on the Gates page names it, its addresses leave that rule too: you could be shut out of this dashboard until you use a recovery code, and sign-ins from them refused.`] })
  ];
}

/** The sites this account owns (GET /api/v1/audiences?mine=1); none when it cannot be read. */
async function ownedAudiences() {
  try { return (await api('/api/v1/audiences?mine=1')).items.filter(a => !a.first_party); } catch { return []; }
}

function createForm(sites) {
  const result = h('div', { id: 'new-list-result' });
  const owner = sites.length ? labeled('Belongs to', h('select', { name: 'audience' }, h('option', { value: '' }, 'This account'), ...sites.map(a => h('option', { value: a.name }, a.name))),
    'Your account, or a site you own: then credentials for that site can use it, whoever holds them, in grants with only that site\'s actions. Leave it as this account for your own credentials.') : null;
  const form = h('form', { class: 'stack', id: 'list-create-form' },
    labeled('Name', h('input', { name: 'name', placeholder: 'Office', maxlength: 80, required: true }), 'Your name for the list, such as the place it describes.'),
    owner,
    labeled('Address ranges', h('textarea', { name: 'cidrs', rows: 4, spellcheck: 'false', placeholder: '203.0.113.0/24\n2001:db8::/32', required: true }), RANGES_HELP),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Create list'), `Creates and publishes the list, which then opens for you to name in grants. Costs ${priceHelp()}. The list is readable by anyone holding a credential that names it.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const audience = owner ? field(form, 'audience') : '';
        const created = await api('/api/v1/address-lists', { method: 'POST', body: { name: field(form, 'name'), cidrs: rangesFrom(field(form, 'cidrs')), ...(audience ? { audience } : {}) } });
        goTo(`#networks/${created.id}`, `Created ${created.name} (${created.id}) for ${money(created.cost_microdollars)}.`);
      } catch (error) { reveal(result, errorBox(error)); }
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
    pageIntro({
      what: 'Make and manage named lists of address ranges (an office, a data centre, a cloud region). Select a list to change or delete it.',
      why: 'A grant that names a list works only from addresses in it, and follows the list when you change it, without reissuing credentials. Use one when many credentials should work from the same places, or when those places change. A list can also limit where this dashboard and your sign-ins work (Gates page).',
      more: h('p', {}, 'Lists are signed and published, so verifiers check them without asking devicebasedauth.org each time, and anyone holding a credential that names a list can read it. Test from a machine with ', h('code', {}, 'dba net test'), '. Read more in ', h('a', { href: '/docs/concepts/address-list.html' }, 'Address list'), ', ', h('a', { href: '/docs/networks.html#lists' }, 'Networks'), ' and ', h('a', { href: '/pricing.html' }, 'pricing'), '.')
    }),
    data.items.length
      ? table(['Name', 'Belongs to', 'Ranges', 'Version', 'Changed', ''], data.items.map(l => [h('a', { href: `#networks/${enc(l.id)}` }, l.name), l.audience ?? 'This account', num(l.count), String(l.ver), date(l.updated_at), h('span', { class: 'mono small' }, l.id)]), { id: 'address-lists' })
      : h('p', { class: 'muted' }, 'No address lists yet.'),
    h('h2', {}, 'Create a list'), createForm(sites)
  ];
}
