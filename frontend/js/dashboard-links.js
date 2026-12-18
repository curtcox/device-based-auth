/**
 * The Provider links page (task B17 VX2, VX10 spend rows): the account's links to its own
 * Google Cloud, Azure, Anthropic and OpenAI organizations, through which DBA mints short-lived
 * vendor tokens (no stored secret), with each link's state, the setup to paste at the vendor, and
 * what it cost in DBA's fees this month. Usage the vendor bills goes to the owner's organization
 * and is not shown here. Link names, targets, errors and snippets are rendered as text only.
 */
import { api } from './api.js';
import { h, $, replace, usd, money, date, copyButton, badge, notice, table, field, dl } from './html.js';
import { state, enc, flash, errorBox, confirmButton, busy, render } from './dashboard.js';
import { directoryPanel } from './dashboard-directory.js';

/** What each provider's link needs (the API's `target` members) and the kinds it can serve. */
export const LINK_FORMS = Object.freeze({
  // `workspace` (domain-wide delegation) is a link of its own, with its domains and scopes as lists.
  google: { label: 'Google Cloud', kinds: ['vertex', 'pubsub', 'fcm', 'workspace'], fields: [
    ['project_number', 'Project number (digits)', true], ['pool_id', 'Workload identity pool id', true], ['provider_id', 'Pool provider id', true],
    ['service_account', 'Service account email (optional; required for workspace)'], ['project_id', 'Project id (for Vertex AI)'], ['region', 'Region (for Vertex AI, e.g. us-central1)'],
    ['domains', 'Workspace domains, comma-separated (workspace only)', false, 'list'], ['delegated_scopes', 'Delegated scope URLs, comma-separated (workspace only)', false, 'list'],
    ['gmail_topic', 'Gmail Pub/Sub topic id for mailbox routes (workspace only)', false]] },
  microsoft: { label: 'Microsoft Azure', kinds: ['graph', 'foundry', 'management'], fields: [
    ['tenant_id', 'Directory (tenant) id', true], ['client_id', 'Application (client) id', true], ['subscription_id', 'Subscription id (optional)'], ['foundry_resource', 'Foundry resource name (for models)']] },
  anthropic: { label: 'Anthropic', kinds: ['messages'], fields: [['organization_id', 'Organization id', true], ['workspace_id', 'Workspace id (optional)']] },
  openai: { label: 'OpenAI', kinds: ['responses'], fields: [['identity_provider_id', 'Identity provider id', true], ['service_account_id', 'Service account id', true]] },
  // Secret links (B19 C5): no workload identity, so the form also takes the vendor secret, which
  // is sent once and sealed; no page ever shows it again.
  twilio: { label: 'Twilio (SMS and calls)', kinds: ['messaging'], secret: 'Auth token, or API key secret', fields: [['account_sid', 'Account SID (AC…)', true], ['from', 'Your Twilio number (+15551234567)', true], ['api_key_sid', 'API key SID (SK…, optional)']] },
  elevenlabs: { label: 'ElevenLabs (text to speech)', kinds: ['speech'], secret: 'API key', fields: [['voice_id', 'Default voice id (optional)']] },
  // ^oidc-broker-links: a broker the owner runs (cloudflare-sts) holds the vendor secret.
  oidc_broker: { label: 'OIDC broker (cloudflare-sts)', kinds: ['api'], fields: [
    ['broker', 'Broker URL (https://…)', true], ['scope', 'Broker profiles, space-separated', true], ['ttl', 'Token lifetime (optional, e.g. 15m)'],
    ['verify', 'Check the token with Cloudflare: cloudflare (default) or none']] }
});

const STATUS_BADGE = { live: 'ok', verifying: 'pending', needs_attention: 'warn', at_limit: 'warn', refused: 'denied' };

function capField(cap = null) {
  return h('label', {}, 'Monthly DBA fee cap ($, optional)', h('input', { name: 'cap', type: 'number', min: '0.000001', max: 1000, step: '0.000001', value: cap == null ? '' : String(cap / 1_000_000) }));
}

const formCap = form => field(form, 'cap') === '' ? null : Math.round(Number(field(form, 'cap')) * 1_000_000);

function capForm(link) {
  const result = h('div', { role: 'status' });
  const form = h('form', { class: 'stack' }, capField(link.monthly_cap_microdollars),
    h('p', { class: 'small muted' }, 'Leave blank for no cap. Changing the cap keeps this month’s spend.'),
    h('button', { type: 'submit', class: 'secondary small' }, `Save cap for ${money(state.config.prices.trust_change)}`), result);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        await api(`/api/v1/links/${enc(link.id)}`, { method: 'PATCH', body: { monthly_cap_microdollars: formCap(form) } });
        flash('success', `Updated the cap for ${link.name}.`); await render();
      } catch (error) { replace(result, errorBox(error)); }
    });
  });
  return h('details', {}, h('summary', {}, 'Change monthly cap'), form);
}

/** A link's status as a badge, including its monthly DBA fee limit. */
export function linkBadge(status) { return badge(STATUS_BADGE[status] || 'warn', String(status).replace(/_/g, ' ')); }

/** One link: state, the vendor's target, this month's DBA fees, setup snippets and actions. */
export function linkCard(link) {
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
        h('pre', { class: 'code', 'aria-label': name }, text), h('div', { class: 'actions' }, copyButton(`Copy ${name}`, () => text))))),
    capForm(link),
    directoryPanel(link),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'secondary small', onclick: async event => {
        await busy(event.currentTarget.parentNode, async () => {
          try {
            const result = await api(`/api/v1/links/${enc(link.id)}/verify`, { method: 'POST', body: {} });
            flash(result.verified ? 'success' : 'warn', result.verified ? `${link.name} is verified${result.status === 'at_limit' ? '; its monthly DBA fee cap still applies' : ''}.` : `${link.name} is not verified yet${result.last_error ? `: ${result.last_error.message}` : ''}.`);
          } catch (error) { flash('error', error.message); }
          await render();
        });
      } }, link.status === 'live' ? 'Check again' : 'Verify'),
      confirmButton('Delete', `Delete link “${link.name}”? DBA stops minting tokens for it at once; remove the rule at the vendor too.`, async () => {
        await api(`/api/v1/links/${enc(link.id)}`, { method: 'DELETE' });
        flash('success', `Deleted ${link.name}.`); await render();
      })));
  return card;
}

function targetFields(provider) {
  const spec = LINK_FORMS[provider];
  return [
    h('fieldset', {}, h('legend', {}, 'What DBA may do with it'),
      spec.kinds.map((kind, i) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'kind', value: kind, checked: i === 0 }), h('code', {}, kind)))),
    spec.fields.map(([name, label, required]) => h('label', {}, label, h('input', { name, required: Boolean(required), maxlength: 200, autocomplete: 'off' }))),
    spec.secret ? h('label', {}, `${spec.secret} (sealed; never shown again)`, h('input', { name: 'secret', type: 'password', required: true, maxlength: 200, autocomplete: 'off' })) : null
  ];
}

/** The create form: provider, name, kinds and the provider's target fields. */
function createForm() {
  const result = h('div', { role: 'status' });
  const fields = h('div', { class: 'stack' }, targetFields('google'));
  const provider = h('select', { name: 'provider' }, Object.entries(LINK_FORMS).map(([id, spec]) => h('option', { value: id }, spec.label)));
  provider.addEventListener('change', () => replace(fields, targetFields(provider.value)));
  const form = h('form', { class: 'stack', id: 'link-form' },
    h('label', {}, 'Provider', provider),
    h('label', {}, 'Link name', h('input', { name: 'name', value: 'My cloud', maxlength: 100, required: true })),
    capField(),
    h('p', { class: 'muted small' }, 'The cap counts DBA token and model-call fees each UTC month. Vendor usage is billed separately; set its limits at the vendor.'),
    fields,
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, `Create link for ${usd(state.config.prices.trust_change)}`),
      h('span', { class: 'muted small' }, 'Then paste the setup at the vendor and verify. Anthropic and OpenAI links open as those vendors enable them.')),
    result);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const spec = LINK_FORMS[provider.value];
      const target = Object.fromEntries(spec.fields.map(([name, , , list]) => [name, list ? field(form, name).split(/[\s,]+/).filter(Boolean) : field(form, name)]).filter(([, v]) => v.length));
      const kinds = [...form.querySelectorAll('input[name="kind"]:checked')].map(i => i.value);
      if (!kinds.length) { replace(result, notice('error', 'Choose at least one thing DBA may do with this link.')); return; }
      try {
        const link = await api('/api/v1/links', { method: 'POST', body: { provider: provider.value, name: field(form, 'name'), kinds, target, monthly_cap_microdollars: formCap(form), ...(spec.secret ? { secret: field(form, 'secret') } : {}) } });
        flash('success', `Created ${link.name}. Paste its setup at the vendor, then verify it.`);
        await render();
        $(`#link-${link.id} details`)?.setAttribute('open', '');
      } catch (error) { replace(result, errorBox(error)); }
    });
  });
  return form;
}

/** #links */
export async function linksView() {
  const data = await api('/api/v1/links');
  const total = data.items.reduce((sum, l) => sum + (l.spend_month?.microdollars || 0), 0);
  return [
    h('h1', { id: 'links' }, 'Provider links'),
    h('p', { class: 'muted' }, 'Links let DBA act in your own cloud or AI organization with short-lived tokens it mints for each call, under a rule you set up at the vendor; nothing secret is stored. Model calls through a link are billed by the vendor to you; DBA charges only its fee per call.'),
    h('p', { class: 'muted small' }, `Choose link failure and limit notices under Site events on the Sites page. Each selected notice costs ${money(state.config.prices.provider_event)}, separate from the link’s token and model fee cap, plus Subetha publishing charges.`),
    data.items.length ? [
      h('p', {}, `DBA fees on links this month: ${usd(total)}`),
      data.items.map(linkCard)
    ] : h('p', { class: 'muted' }, 'No provider links yet.'),
    table(['Provider', 'Can serve'], Object.values(LINK_FORMS).map(s => [s.label, s.kinds.join(', ')]), { class: 'small' }),
    h('h2', {}, 'Create a link'), createForm()
  ];
}
