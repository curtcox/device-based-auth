/**
 * The Provider links page (task B17 VX2, VX10 spend rows): the account's links to its own
 * Google Cloud, Azure, Anthropic and OpenAI organizations, through which DBA mints short-lived
 * vendor tokens (no stored secret), with each link's state, the setup to paste at the vendor, and
 * what it cost in DBA's fees this month. Usage the vendor bills goes to the owner's organization
 * and is not shown here. Link names, targets, errors and snippets are rendered as text only.
 */
import { api } from './api.js';
import { h, $, replace, usd, money, date, copyButton, badge, notice, table, field, dl, either } from './html.js';
import { state, enc, flash, errorBox, confirmButton, busy, render, flashError, reveal } from './dashboard.js';
import { directoryPanel } from './dashboard-directory.js';
import { labeled, checkLabel, withHelp, buttonHelp } from './help.js';
import { FIELD_HELP, KIND_HELP, linksIntro } from './links-help.js';
import { LINK_FORMS } from './link-forms.js';

const FINISH_LABELS = { federation_rule_id: 'Federation rule id (fdrl_…)' };
const STATUS_BADGE = { live: 'ok', verifying: 'pending', needs_attention: 'warn', at_limit: 'warn', refused: 'denied' };

function capField(cap = null) {
  return labeled('Monthly DBA fee cap ($, optional)', h('input', { name: 'cap', type: 'number', min: '0.000001', max: 1000, step: '0.000001', value: cap == null ? '' : String(cap / 1_000_000) }),
    'The most devicebasedauth.org may charge in its own fees through this link each UTC month; past it, the link refuses tokens and calls until the next month. Empty means no cap. The vendor’s own usage is not counted.');
}

const formCap = form => field(form, 'cap') === '' ? null : Math.round(Number(field(form, 'cap')) * 1_000_000);

function capForm(link) {
  const result = h('div', { role: 'status' });
  const form = h('form', { class: 'stack' }, capField(link.monthly_cap_microdollars),
    h('p', { class: 'small muted' }, 'Leave blank for no cap. Changing the cap keeps this month’s spend.'),
    withHelp(h('button', { type: 'submit', class: 'secondary small' }, `Save cap for ${money(state.config.prices.trust_change)}`), `Saves the new cap at once and charges ${money(state.config.prices.trust_change)}. You may be asked to confirm your sign-in.`), result);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        await api(`/api/v1/links/${enc(link.id)}`, { method: 'PATCH', body: { monthly_cap_microdollars: formCap(form) } });
        flash('success', `Updated the cap for ${link.name}.`); await render();
      } catch (error) { reveal(result, errorBox(error)); }
    });
  });
  return h('details', {}, h('summary', {}, 'Change monthly cap'), form);
}

/** The vendors this server can link, as [id, form]; the rest are named, not offered. */
const offered = () => Object.entries(LINK_FORMS).filter(([id]) => state.config.link_providers.includes(id));

/** A vendor's name for a sentence, without what its label adds in brackets. */
const plainName = ([, spec]) => spec.label.replace(/ \(.*\)$/, '');

/** A link's status as a badge, including its monthly DBA fee limit. */
function linkBadge(status) { return badge(STATUS_BADGE[status] || 'warn', String(status).replace(/_/g, ' ')); }

/** One link: state, the vendor's target, this month's DBA fees, setup snippets and actions. */
function linkCard(link) {
  const spend = link.spend_month || { microdollars: 0, calls: 0 };
  const card = h('article', { class: 'card stack', id: `link-${link.id}` },
    h('h3', {}, link.name, ' ', linkBadge(link.status)),
    dl([
      ['Provider', `${LINK_FORMS[link.provider]?.label ?? link.provider} · ${link.operations.join(', ')}`],
      ...Object.entries(link.target || {}).map(([k, v]) => [k.replace(/_/g, ' '), h('code', {}, String(v))]),
      ['This month', `${usd(spend.microdollars)} in DBA fees · ${spend.calls} paid ${spend.calls === 1 ? 'call' : 'calls'} (the vendor bills its own usage to you)`],
      ['Monthly DBA fee cap', link.monthly_cap_microdollars == null ? 'No cap' : money(link.monthly_cap_microdollars)],
      ['Verified', link.verified_at ? date(link.verified_at) : 'not yet'],
      ...(link.probe_due_at ? [['Next check', date(link.probe_due_at)]] : [])
    ]),
    link.status === 'at_limit' ? notice('warn', link.limit_reason === 'vendor_429' ? 'The vendor reported a rate or quota limit. Check its usage and retry instructions; this is separate from your DBA fee cap.' : 'This link has reached its monthly DBA fee cap. Raise it or wait for the next UTC month. Set vendor usage limits at the vendor too.') : null,
    link.last_error ? notice('warn', h('strong', {}, link.last_error.code, ': '), link.last_error.message) : null,
    h('details', {}, h('summary', {}, 'Setup at the vendor'),
      h('p', { class: 'small' }, 'Issuer ', h('code', {}, link.setup.issuer), ' · subject ', h('code', {}, link.setup.subject), ' · audience ', h('code', {}, link.setup.audience)),
      Object.entries(link.setup.snippets || {}).map(([name, text]) => h('div', { class: 'stack' },
        h('pre', { class: 'code', 'aria-label': name }, text), h('div', { class: 'actions' }, withHelp(copyButton(`Copy ${name}`, () => text), 'Copies this text, to paste into the vendor’s console or configuration as the setup says.'))))),
    link.setup.finish_with.length ? finishForm(link) : null,
    capForm(link),
    directoryPanel(link),
    linkActions(link));
  return card;
}

/** Check a link with the vendor, say how it went, and show it as it is now. `body` may finish its setup. */
async function verifyLink(link, body = {}) {
  try {
    const result = await api(`/api/v1/links/${enc(link.id)}/verify`, { method: 'POST', body });
    flash(result.verified ? 'success' : 'warn', result.verified ? `${link.name} is verified${result.status === 'at_limit' ? '; its monthly DBA fee cap still applies' : ''}.` : `${link.name} is not verified yet${result.last_error ? `: ${result.last_error.message}` : ''}.`);
  } catch (error) { flashError(error); }
  await render();
}

/** The last step of a link whose vendor makes something the link needs, once its setup is done there. */
function finishForm(link) {
  const form = h('form', { class: 'stack' },
    link.setup.finish_with.map(name => labeled(FINISH_LABELS[name] ?? name, h('input', { name, value: link.target[name] ?? '', required: true, maxlength: 200, autocomplete: 'off', spellcheck: 'false' }), FIELD_HELP[name])),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save and verify'), 'Saves this with the link and tries the link at once. Free. You can correct it until the link has worked; after that it is fixed, and another rule needs another link.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, () => verifyLink(link, { target: Object.fromEntries(link.setup.finish_with.map(name => [name, field(form, name)])) }));
  });
  return form;
}

/** Verify and Delete, with what each does. */
function linkActions(link) {
  const verify = link.setup.finish_with.length ? null : h('button', { type: 'button', class: 'secondary small', onclick: event => busy(event.currentTarget.closest('.actions'), () => verifyLink(link)) }, link.status === 'live' ? 'Check again' : 'Verify');
  const remove = confirmButton('Delete', `Delete link “${link.name}”? DBA stops minting tokens for it at once; remove the rule at the vendor too.`, async () => {
    await api(`/api/v1/links/${enc(link.id)}`, { method: 'DELETE' });
    flash('success', `Deleted ${link.name}.`); await render();
  });
  const help = buttonHelp([
    ...(verify ? [[verify, LINK_FORMS[link.provider]?.secret
      ? 'Tries the link now with a harmless call to the vendor and updates its status. Free. Use it after creating the link or fixing a problem.'
      : 'Tries the link now: gets a token from the vendor, makes a harmless call, and checks that the vendor refuses anyone but this link. Free. Use it after pasting the setup at the vendor, or after fixing a problem.']] : []),
    [remove.querySelector('button'), 'Stops devicebasedauth.org using this link at once, so devices, jobs and features that rely on it start failing. Cannot be undone. Remove the rule or secret at the vendor too.']
  ]);
  return h('div', { class: 'stack' }, h('div', { class: 'actions' }, verify, remove), help);
}

/** The fields of a provider's form that something here uses: mailbox routes need the operator's Google client. */
const usedFields = spec => spec.fields.filter(([name]) => name !== 'gmail_topic' || state.config.gmail_routes);

function targetFields(provider) {
  const spec = LINK_FORMS[provider];
  return [
    h('fieldset', {}, h('legend', {}, 'What DBA may do with it'),
      spec.kinds.map((kind, i) => checkLabel(h('input', { type: 'checkbox', name: 'kind', value: kind, checked: i === 0 }), h('code', {}, kind), KIND_HELP[`${provider}:${kind}`] || KIND_HELP[kind] || 'Lets the link be used for this kind of vendor call.'))),
    usedFields(spec).map(([name, label, required]) => labeled(label, h('input', { name, required: Boolean(required), maxlength: 200, autocomplete: 'off' }), FIELD_HELP[name] || 'A value from your vendor account that the link needs.')),
    spec.secret ? labeled(`${spec.secret} (sealed; never shown again)`, h('input', { name: 'secret', type: 'password', required: true, maxlength: 200, autocomplete: 'off' }),
      `Your ${spec.label} ${spec.secret.toLowerCase()}. It is sent once and stored encrypted; devicebasedauth.org uses it only to make this link’s calls, and no page shows it again. Calls made with it are billed by the vendor to you.`) : null
  ];
}

/** The create form: provider, name, kinds and the provider's target fields. */
function createForm() {
  const result = h('div', { role: 'status' });
  const choices = offered();
  const fields = h('div', { class: 'stack' }, targetFields(choices[0][0]));
  const provider = h('select', { name: 'provider' }, choices.map(([id, spec]) => h('option', { value: id }, spec.label)));
  provider.addEventListener('change', () => replace(fields, targetFields(provider.value)));
  const form = h('form', { class: 'stack', id: 'link-form' },
    labeled('Provider', provider, 'The vendor to link to. The fields below change to what that vendor needs.'),
    labeled('Link name', h('input', { name: 'name', value: 'My cloud', maxlength: 100, required: true }), 'Your own name for the link, up to 100 characters, shown on its card and in its notices.'),
    capField(),
    h('p', { class: 'muted small' }, 'The cap counts DBA token and model-call fees each UTC month. Vendor usage is billed separately; set its limits at the vendor.'),
    fields,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Create link for ${usd(state.config.prices.trust_change)}`),
      `Charges ${money(state.config.prices.trust_change)} and saves the link, unverified. Then paste its setup at the vendor and press Verify. Once it works, devices and API keys you allow to use links can act in your vendor account with whatever permissions you granted there. You may be asked to confirm your sign-in.`),
      h('span', { class: 'muted small' }, 'Then paste the setup at the vendor and verify.')),
    result);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const spec = LINK_FORMS[provider.value];
      const target = Object.fromEntries(usedFields(spec).map(([name, , , list]) => [name, list ? field(form, name).split(/[\s,]+/).filter(Boolean) : field(form, name)]).filter(([, v]) => v.length));
      const kinds = [...form.querySelectorAll('input[name="kind"]:checked')].map(i => i.value);
      if (!kinds.length) { reveal(result, notice('error', 'Choose at least one thing DBA may do with this link.')); return; }
      try {
        const link = await api('/api/v1/links', { method: 'POST', body: { provider: provider.value, name: field(form, 'name'), kinds, target, monthly_cap_microdollars: formCap(form), ...(spec.secret ? { secret: field(form, 'secret') } : {}) } });
        flash('success', `Created ${link.name}. Paste its setup at the vendor, then verify it.`);
        await render();
        $(`#link-${link.id} details`)?.setAttribute('open', '');
      } catch (error) { reveal(result, errorBox(error)); }
    });
  });
  return form;
}

/** #links */
export async function linksView() {
  const data = await api('/api/v1/links');
  const cannot = Object.entries(LINK_FORMS).filter(([id]) => !state.config.link_providers.includes(id)).map(plainName);
  const total = data.items.reduce((sum, l) => sum + (l.spend_month?.microdollars || 0), 0);
  return [
    h('h1', { id: 'links' }, 'Provider links'), linksIntro(offered().map(plainName)),
    h('p', { class: 'muted' }, 'Links let DBA act in your own cloud or AI organization with short-lived tokens it mints for each call, under a rule you set up at the vendor; nothing secret is stored. Model calls through a link are billed by the vendor to you; DBA charges only its fee per call.'),
    h('p', { class: 'muted small' }, `Choose link failure and limit notices under Site events on the Sites page. Each selected notice costs ${money(state.config.prices.provider_event)}, separate from the link’s token and model fee cap, plus Subetha publishing charges.`),
    data.items.length ? [
      h('p', {}, `DBA fees on links this month: ${usd(total)}`),
      data.items.map(linkCard)
    ] : h('p', { class: 'muted' }, 'No provider links yet.'),
    table(['Provider', 'Can serve'], offered().map(([, s]) => [s.label, s.kinds.join(', ')]), { class: 'small' }),
    cannot.length ? h('p', { class: 'muted small', id: 'cannot-link' }, `This site cannot link ${either(cannot)} yet.`) : null,
    h('h2', {}, 'Create a link'), createForm()
  ];
}
