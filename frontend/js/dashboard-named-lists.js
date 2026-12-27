/**
 * Places and hours page (spec/lists.md §2, src/api/named-lists.js): the account's named lists of
 * areas and of opening hours, which grants name in where.lists and when.lists. Address lists have
 * their own page (dashboard-networks.js).
 */
import { api } from './api.js';
import { h, mono, date, copyButton, table, field, money } from './html.js';
import { enc, flash, confirmButton, onSubmit, render, state, goTo } from './dashboard.js';
import { pageIntro, labeled, withHelp } from './help.js';
import { LIST_LIFE_DAYS, usedBy } from './dashboard-networks.js';
import { areaLine } from './dashboard-changes.js';
import { entriesFrom, linesFrom } from './list-text.js';

const KINDS = {
  area: {
    path: '/api/v1/area-lists', id: /^arl_/, entries: 'areas', noun: 'area list', title: 'Places', decides: 'where',
    grant: ref => ({ where: { source: 'device', lists: [ref] } }),
    label: 'Areas', placeholder: '38.627, -90.199, 500', example: 'Offices',
    help: 'One per line. A circle is latitude, longitude, metres: 38.627, -90.199, 500. A shape is its corners with ; between them: 38.6, -90.2; 38.7, -90.2; 38.7, -90.1. A # starts a comment.'
  },
  hours: {
    path: '/api/v1/hours-lists', id: /^hrl_/, entries: 'windows', noun: 'hours list', title: 'Hours', decides: 'when',
    grant: ref => ({ when: { lists: [ref] } }),
    label: 'Days and times', placeholder: 'mon-fri 09:00-17:00', example: 'Opening hours',
    help: 'One per line, such as mon-fri 09:00-17:00, sat,sun 10:00-14:00 or daily 22:00-06:00 (which runs into the next morning). A # starts a comment.'
  }
};

const TIME_ZONE_HELP = 'The IANA name of the zone the times are in, such as America/Chicago. It follows that zone\'s summer time.';
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const entriesField = (kind, value) => labeled(KINDS[kind].label, h('textarea', { name: 'entries', rows: 5, spellcheck: 'false', required: true, placeholder: KINDS[kind].placeholder, value }), KINDS[kind].help);
const zoneField = (kind, value) => kind === 'hours' ? labeled('Time zone', h('input', { name: 'tz', required: true, spellcheck: 'false', value }), TIME_ZONE_HELP) : null;

/** The list a form describes; `before` holds the entries it had. */
const bodyFrom = (kind, form, before) => ({
  name: field(form, 'name'), ...(kind === 'hours' ? { tz: field(form, 'tz') } : {}), [KINDS[kind].entries]: entriesFrom(kind, field(form, 'entries'), before)
});

async function listView(id) {
  const kind = KINDS.hours.id.test(id) ? 'hours' : 'area';
  const k = KINDS[kind];
  const path = `${k.path}/${enc(id)}`;
  const list = await api(path);
  const entries = list[k.entries];
  const grant = JSON.stringify(k.grant({ id: list.id, uri: list.uri }));
  const prices = state.config.prices;
  const form = h('form', { class: 'stack', id: 'named-list-form' },
    labeled('Name', h('input', { name: 'name', value: list.name, maxlength: 100, required: true }), 'Your name for the list. Grants name it by id, so renaming changes nothing for them.'),
    zoneField(kind, list.tz), entriesField(kind, linesFrom(kind, entries)),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save list'), [h('strong', {}, `Changes ${k.decides} every credential naming this list works, without reissuing them, `),
      `within a minute or so. Costs ${money(prices.address_list)} per started 16 KiB, plus ${money(prices.address_list_day)} for each day it adds to the list's 13 months of publishing. Taking lines out needs nothing more; any other change needs a recent sign-in.`])));
  return [
    h('p', {}, h('a', { href: '#lists' }, '← Places and hours')),
    h('h1', { id: 'named-list' }, list.name),
    pageIntro({
      what: `One ${k.noun}: change it, see which live credentials name it, copy the entry that names it in a grant, or delete it.`,
      why: kind === 'area' ? 'Come here when the places a group of credentials should work in change, such as a new office, so they follow without being reissued.' : 'Come here when the hours a group of credentials should work in change, such as a shop\'s opening times, so they follow without being reissued.',
      more: h('p', {}, 'Verifiers fetch the signed, published copy, and one that cannot get it refuses. Anyone who knows its address can read it. Read more in ', h('a', { href: '/docs/named-lists.html' }, 'Named area and hours lists'), '.')
    }),
    h('p', { class: 'muted small' }, mono(list.id), ` · version ${list.ver} · changed ${date(list.updated_at)}`),
    kind === 'area' ? h('ul', { id: 'list-areas' }, entries.map(a => h('li', {}, areaLine(a)))) : null,
    h('div', { class: 'actions' }, withHelp(copyButton('Copy grant entry', () => grant, { id: 'copy-list-entry' }), `Copies the part of a grant that limits ${k.decides} it works to this list.`), h('code', { class: 'small' }, list.uri)),
    usedBy(list, k.decides),
    h('h2', {}, 'Change it'),
    onSubmit(form, h('div', { id: 'named-list-result' }), async () => {
      const saved = await api(path, { method: 'PUT', body: bodyFrom(kind, form, entries) });
      await render();
      flash('success', `Saved ${saved.name}, version ${saved.ver}, for ${money(saved.cost_microdollars)}.`);
    }),
    h('h2', {}, 'Delete'),
    confirmButton('Delete list', `Delete “${list.name}”?`, async () => {
      await api(path, { method: 'DELETE' });
      goTo('#lists', `Deleted ${list.name}.`);
    }, { help: [h('strong', {}, 'Cannot be undone. '), `Every credential naming the list stops working through it within a minute or so${list.used_by.length ? ` (${list.used_by.length} live now, listed above)` : ''}. Free. Needs a recent sign-in.`] })
  ];
}

function createForm(kind) {
  const k = KINDS[kind];
  const prices = state.config.prices;
  const form = h('form', { class: 'stack', id: `${kind}-list-form` },
    labeled('Name', h('input', { name: 'name', placeholder: k.example, maxlength: 100, required: true }), 'Your name for the list.'),
    zoneField(kind, localZone()), entriesField(kind, ''),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Create ${k.noun}`),
      `Creates and publishes the list, which then opens for you to name in grants. Costs about ${money(prices.address_list + LIST_LIFE_DAYS * prices.address_list_day)}, with 13 months of publishing. Anyone who knows its address can read it.`)));
  return onSubmit(form, h('div', { id: `${kind}-list-result` }), async () => {
    const created = await api(k.path, { method: 'POST', body: bodyFrom(kind, form) });
    goTo(`#lists/${created.id}`, `Created ${created.name} for ${money(created.cost_microdollars)}.`);
  });
}

const listTable = (kind, items) => items.length
  ? table(['Name', 'Version', 'Changed', ''], items.map(l => [h('a', { href: `#lists/${enc(l.id)}` }, l.name), String(l.ver), date(l.updated_at), mono(l.id)]), { id: `${kind}-lists` })
  : h('p', { class: 'muted', id: `${kind}-lists` }, `No ${KINDS[kind].noun}s yet.`);

/** The page: every list of places and of hours, or one (#lists/arl_…, #lists/hrl_…). */
export async function namedListsView(id) {
  if (id) return listView(id);
  const lists = await Promise.all(Object.values(KINDS).map(k => api(k.path)));
  return [
    h('h1', { id: 'lists' }, 'Places and hours'),
    pageIntro({
      what: 'Make and manage named lists of places (such as your offices) and of days and times (such as opening hours).',
      why: 'A grant that names a list works only in those places or hours, and follows the list when you change it, without reissuing credentials. Use one when the same places or hours belong in many grants, or will change.',
      more: h('p', {}, 'For network addresses, use ', h('a', { href: '#networks' }, 'Address lists'), '. Read more in ', h('a', { href: '/docs/named-lists.html' }, 'Named area and hours lists'), '. From a terminal: ', h('code', {}, 'dba area-lists'), ' and ', h('code', {}, 'dba hours-lists'), '.')
    }),
    Object.keys(KINDS).map((kind, i) => [h('h2', {}, KINDS[kind].title), listTable(kind, lists[i].items), h('h3', {}, `Create an ${KINDS[kind].noun}`), createForm(kind)])
  ];
}
