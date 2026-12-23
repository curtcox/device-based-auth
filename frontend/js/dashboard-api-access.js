/**
 * Dashboard pages for machine access: issuing a credential by API, account API keys and enrollment
 * tokens.
 */
import { api } from './api.js';
import { h, $, replace, usd, money, num, date, pretty, copyButton, badge, notice, table, field } from './html.js';
import { validateGrants } from '/lib/verify/index.js';
import { state, view, enc, flash, errorBox, confirmButton, busy, refreshStrip, render, reveal } from './dashboard.js';
import { pageIntro, labeled, checkLabel, withHelp, hint, describe } from './help.js';
import { agentKeysSection } from './dashboard-agent-keys.js';
import { oauthClientsSection } from './dashboard-oauth-clients.js';

/** The only sites an API key may act for, or a connected app may change (nothing for one without a limit). */
const siteLimits = key => key.audiences ? h('p', { class: 'small' }, key.kind === 'oauth' ? 'May change only ' : 'Works only for ', h('strong', {}, key.audiences.join(', ')), key.audience_limit_microdollars === undefined ? '.' : [', spending at most ', usd(key.audience_limit_microdollars), ' a month on them.']) : null;

/** Account API-key scopes (src/services/first-party.js DBA_SCOPES). */
const SCOPES = {
  'account:read': 'Read the account balance and monthly spend.',
  'transactions:read': 'Read the account ledger and audit trail.',
  'credentials:read': 'List and read devices, credentials and decisions.',
  'credentials:issue': 'Issue credentials (paid from the balance).',
  'credentials:revoke': 'Revoke credentials and devices.',
  'audiences:read': 'Read registered audiences.',
  'audiences:write': 'Register and change audiences you own.',
  'events:issue': 'Get short-lived publishing tokens for consented site events for first-party audiences you own (paid from the balance).',
  authorize: 'Ask for online authorization decisions for audiences you own (paid from the balance).',
  'provenance:sign': 'Get signed provenance statements for content you publish.',
  'models:invoke': 'Call AI models through your provider links (the broker fee is paid from the balance).'
};

/** The command for the commonest job people make a key for, from docs/samples/staging-audience.sh. */
const KEYLESS_ENROLL = `dba enroll --aud devicebasedauth.org --name "Site setup" \\
  --grant '{"actions":["dba:audiences:read","dba:audiences:write"],"resources":["example.com"],"limits":{"spend_usd_per_month":1}}'`;

const DEVICE_KINDS = ['browser', 'phone', 'desktop', 'server', 'cli', 'agent', 'iot', 'other'];

/** The audience checkboxes of the issue and token forms, all described by one hint. */
function audienceBoxes(audiences, help) {
  const line = hint(help);
  line.classList.add('hint-line');
  return h('fieldset', {}, h('legend', {}, 'Audiences'), line, audiences.map(a => h('label', { class: 'check', title: a.description || '' },
    describe(h('input', { type: 'checkbox', name: 'aud', value: a.name, checked: a.name === 'hashbin.org' }), line), a.name)));
}

const GRANTS_DOC = ['Build them with the ', h('a', { href: '/tools/builder.html' }, 'grant builder'), ' or read ', h('a', { href: '/docs/concepts/grant.html' }, 'Grant'), '.'];

// ---------------------------------------------------------------------------------------------
// Issue by API

/** Page #issue: issue a credential for a device public key, paid from the balance. */
export async function issue() {
  const audiences = (await api('/api/v1/audiences', { auth: false })).items;
  const example = pretty([{ actions: ['hashbin:content:write'], limits: { spend_usd_per_month: 5 } }]);
  const form = h('form', { class: 'stack', id: 'issue-form' },
    labeled('Device public key (JWK)', h('textarea', { name: 'public_jwk', rows: 5, required: true, placeholder: '{ "kty": "EC", "crv": "P-256", "x": "…", "y": "…" }', spellcheck: 'false' }),
      'The device\'s public key as JSON (kty, crv, x, y). Only the public part: the private key never leaves the device. The credential works only with the matching private key.'),
    h('div', { class: 'row' },
      labeled('Device name', h('input', { name: 'name', value: 'API-issued device', maxlength: 100 }),
        'A name you will recognize in your lists. It is written into the credential, so sites it is shown to see it.'),
      labeled('Kind', h('select', { name: 'kind' }, DEVICE_KINDS.map(k => h('option', { value: k, selected: k === 'server' }, k))),
        'What sort of device it is, for your lists and the credential. It does not change what the credential allows.'),
      labeled('Lifetime (days)', h('input', { name: 'days', type: 'number', min: '0.01', max: '400', step: 'any', value: '30' }),
        'How long it lasts, up to 400 days. The device can renew it before then (each renewal is charged); shorter limits the harm of a leaked key.')),
    audienceBoxes(audiences, 'The sites this credential can be used at. A site refuses a credential that does not name it, and every action in the grants must belong to a site ticked here.'),
    labeled('Grants (JSON array)', h('textarea', { name: 'grants', rows: 8, required: true, spellcheck: 'false', value: example }),
      ['What the device may do: a JSON array of grants, each listing actions and optional limits such as spending, uses, places or times. ', ...GRANTS_DOC]),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Issue for ${usd(state.config.prices.issue)}`),
      `Charges ${usd(state.config.prices.issue)} to your balance (revoking it later is included) and shows the signed credential to install on the device. It is announced in your security notices; grants with devicebasedauth.org permissions (dba:*) need a recent sign-in.`),
    h('span', { class: 'muted small' }, `${num(state.config.prices.issue)} µ$, including its revocation.`)));
  const result = h('div', { id: 'issue-result' });
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      replace(result);
      let jwk, grants;
      try { jwk = JSON.parse(field(form, 'public_jwk')); } catch { reveal(result, notice('error', 'The public key is not valid JSON.')); return; }
      try { grants = JSON.parse(field(form, 'grants')); } catch { reveal(result, notice('error', 'The grants are not valid JSON.')); return; }
      const problems = validateGrants(grants);
      if (problems.length) { reveal(result, notice('error', h('strong', {}, 'The grants are not valid: '), h('ul', {}, problems.map(p => h('li', {}, p))))); return; }
      if (jwk.d) { reveal(result, notice('error', 'That is a private key. Send only the public part (kty, crv, x, y).')); return; }
      const aud = [...form.querySelectorAll('input[name="aud"]:checked')].map(i => i.value);
      try {
        const issued = await api('/api/v1/credentials', { method: 'POST', body: { public_jwk: jwk, aud, grants, device: { name: field(form, 'name'), kind: field(form, 'kind') }, lifetime_seconds: Math.round(Number(field(form, 'days')) * 86400) } });
        reveal(result, notice('success', h('p', {}, `Issued `, h('a', { href: `#credential/${enc(issued.cid)}` }, issued.cid), ` for ${money(issued.cost_microdollars)}.`),
          h('div', { class: 'actions' }, withHelp(copyButton('Copy credential', () => issued.credential), 'Copies the signed credential to install on the device. It is not secret on its own: it is useless without the device\'s private key.')),
          h('pre', { class: 'code wrap' }, issued.credential)));
        refreshStrip();
      } catch (error) { reveal(result, errorBox(error)); }
    });
  });
  return [
    h('h1', {}, 'Issue a credential'),
    pageIntro({
      what: 'Issue a credential for a device whose public key you already have, such as a server, CI job or agent, without the device enrolling itself.',
      why: ['Use it when the device cannot run the enrollment flow. Devices that can open a browser or run ', h('code', {}, 'dba enroll'), ' should enroll themselves, so you approve them on the Approvals page instead.'],
      more: [
        'The credential is issued at once, charged to your balance and counted against your daily issuance limit (Account page). You hand the signed credential to the device yourself.',
        h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/credential.html' }, 'Credential'), ' and ', h('a', { href: '/docs/concepts/grant.html' }, 'Grant'), ', and see ', h('a', { href: '/pricing.html' }, 'pricing'), '.')
      ]
    }),
    form, result
  ];
}


// ---------------------------------------------------------------------------------------------
// API keys

/** Page #keys: create and revoke account API keys. */
export async function keys() {
  const [data, agentKeys, oauthClients] = await Promise.all([api('/api/v1/keys'), agentKeysSection().catch(error => [h('h2', {}, 'Agent keys'), errorBox(error)]),
    oauthClientsSection().catch(error => [h('h2', {}, 'Registered clients'), errorBox(error)])]);
  const created = h('div', { id: 'new-key' });
  const scopesHelp = h('p', { class: 'hint' }, 'Tick only what the key needs: anyone holding its secret can do all of it for your account. Reads made with an API key cost ', usd(state.config.prices.read), ' each; issuing and decisions cost their usual price.');
  const form = h('form', { class: 'stack', id: 'key-form' },
    labeled('Name', h('input', { name: 'name', value: 'API key', maxlength: 64, required: true }),
      'A label to tell keys apart, such as the server or script that uses it. It appears in this list and your security notices.'),
    labeled('Only for these sites (optional)', h('input', { name: 'audiences', maxlength: 2000, placeholder: 'example.com', autocapitalize: 'none', spellcheck: 'false' }),
      ['Limits the key to these of your sites, separated by commas: it then works for no other. Such a key can hold only the ', h('code', {}, 'authorize'), ' and ', h('code', {}, 'events:issue'), ' scopes. Left empty, it works for every site you own.']),
    h('fieldset', {}, h('legend', {}, 'Scopes'), scopesHelp, Object.entries(SCOPES).map(([scope, text]) =>
      checkLabel(describe(h('input', { type: 'checkbox', name: 'scope', value: scope, checked: scope === 'credentials:read' }), scopesHelp), h('code', {}, scope), text))),
    withHelp(h('button', { type: 'submit' }, 'Create key'),
      'Makes the key and shows its secret once; only a digest is kept, so copy it then. Free. It needs a recent sign-in and is announced in your security notices.'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const scopes = [...form.querySelectorAll('input[name="scope"]:checked')].map(i => i.value);
      const typed = field(form, 'audiences').trim();
      const audiences = typed ? { audiences: typed.split(/[\s,]+/).filter(Boolean) } : {};
      try {
        const key = await api('/api/v1/keys', { method: 'POST', body: { name: field(form, 'name'), scopes, ...audiences } });
        const list = await keys();
        replace(view, list);
        reveal($('#new-key'), notice('warn', h('p', {}, h('strong', {}, 'Copy this secret now. '), 'It is shown once and only its digest is stored.'),
          h('div', { class: 'secret', id: 'key-secret' }, key.secret), h('div', { class: 'actions' }, withHelp(copyButton('Copy secret', () => key.secret), 'Copies the secret. Keep it where your server reads secrets, never in code or logs; it cannot be shown again.')),
          h('p', { class: 'small' }, 'Use it as ', h('code', {}, 'Authorization: ApiKey <secret>'), `. It has ${key.secret.length} characters: check that all of them were stored.`),
          h('p', { class: 'small', id: 'key-store-help' }, 'On a Mac, the password prompt of ', h('code', {}, 'security'), ' keeps only the first 128 characters. Copy the secret, then store it whole with: ',
            h('code', {}, 'security add-generic-password -U -a "$USER" -s dba-api-key -w "$(pbpaste)"'))));
      } catch (error) { reveal(created, errorBox(error)); }
    });
  });
  const revokeHelp = hint(h('strong', {}, 'Revoke'), ': the key stops working at once, and every request made with it is refused. A connected app is cut off and must be connected again. Free, and it cannot be undone: make a new key to replace one.');
  const rows = data.items.map(k => [
    [h('strong', {}, k.name), k.kind === 'oauth' ? [' ', badge('active', 'connected app')] : null], h('div', {}, h('span', { class: 'mono small' }, k.scopes.join(' ')), siteLimits(k)), date(k.created_at),
    k.revoked_at ? badge('revoked') : confirmButton('Revoke', `Revoke “${k.name}”?`, async () => {
      await api(`/api/v1/keys/${enc(k.id)}`, { method: 'DELETE' });
      flash('success', `Revoked ${k.name}.`); await render();
    }, { describedBy: revokeHelp })
  ]);
  return [
    h('h1', {}, 'API keys'),
    pageIntro({
      what: 'Create and revoke account API keys, agent keys for hosted AI agents, and OAuth clients for products that ask you for a client ID and secret.',
      why: 'Use an API key for your own servers and scripts that list, issue or revoke credentials, or ask for online decisions for your sites. For a key bound to one device, enroll the device instead.',
      more: [
        'An API key acts for your whole account within its scopes, unless you limit it to some of your sites, and what it issues is paid from your balance, so keep it out of code and logs. At most 25 API keys and connected apps can be active at once.',
        h('p', {}, 'Read more in ', h('a', { href: '/docs/api/credentials.html' }, 'the credentials API'), ', ', h('a', { href: '/docs/concepts/agent-key.html' }, 'Agent key'), ' and ', h('a', { href: '/docs/agents.html' }, 'Agents'), '.')
      ]
    }),
    h('section', { id: 'key-or-device' },
      h('h2', {}, 'Do you need an API key?'),
      h('p', {}, 'Often not. An enrolled device keeps its own key, so there is no secret to copy or leak, and its grants can name one site and a spending limit.'),
      table(['Job', 'Use'], [
        ['Commands on your own computer', 'An enrolled device'],
        ['A CI job or a server that runs commands', ['An enrolled device, or an ', h('a', { href: '#tokens' }, 'enrollment token'), ' for many']],
        ['An AI agent', ['Its own sign-in (OAuth) to the MCP server, or an enrolled device']],
        ['Registering or changing your site', ['An enrolled device: ', h('a', { href: '/docs/site-setup.html' }, 'Register your site')]],
        ['Your server asking for online decisions (/authorize)', 'An API key with only the authorize scope, limited to that site']
      ]),
      h('p', {}, 'To enroll a device that may change one site: '),
      h('pre', { class: 'code' }, KEYLESS_ENROLL)),
    h('p', { class: 'muted' }, 'Apps you connected to the MCP server (OAuth) are listed with the keys; revoking one cuts it off at once.'),
    created,
    rows.length ? [h('p', { class: 'small' }, revokeHelp), table(['Name', 'Scopes', 'Created', ''], rows)] : h('p', { class: 'muted' }, 'No API keys yet.'),
    h('h2', {}, 'Create an API key'), form,
    agentKeys,
    oauthClients
  ];
}

// ---------------------------------------------------------------------------------------------
// Enrollment tokens (task B2)

/** Page #tokens: create and revoke enrollment tokens (task B2). */
export async function tokens() {
  const [data, audiences] = await Promise.all([api('/api/v1/enrollment-tokens'), api('/api/v1/audiences', { auth: false })]);
  const created = h('div', { id: 'new-token' });
  const form = h('form', { class: 'stack', id: 'token-form' },
    h('div', { class: 'row' },
      labeled('Name', h('input', { name: 'name', value: 'Fleet', maxlength: 64, required: true }), 'A label for the fleet or job it is for. It appears in this list and your security notices.'),
      labeled('Devices (max uses)', h('input', { name: 'max_uses', type: 'number', min: '1', max: '10000', step: '1', value: '10', required: true }), 'How many devices can enroll with it, up to 10,000. Once used up, it stops working.'),
      labeled('Valid for (days)', h('input', { name: 'days', type: 'number', min: '0.01', max: '90', step: 'any', value: '7', required: true }), 'How long devices can enroll with it, up to 90 days. Credentials already issued are not affected when it ends.'),
      labeled('Credential lifetime (days)', h('input', { name: 'lifetime_days', type: 'number', min: '0.01', max: '400', step: 'any', value: '30', required: true }), 'How long each device\'s credential lasts, up to 400 days. Devices can renew before then (each renewal is charged).')),
    audienceBoxes(audiences.items, 'The sites the enrolled devices can be used at. A device may ask for fewer of these, never more.'),
    labeled('Grants (JSON array)', h('textarea', { name: 'grants', rows: 6, required: true, spellcheck: 'false', value: pretty([{ actions: ['hashbin:content:write'] }]) }),
      ['What every enrolled device may do: these grants, or narrower ones the device asks for. ', ...GRANTS_DOC]),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Create token'),
      `Makes the token and shows it once. Free to create; each device that enrolls with it costs ${usd(state.config.prices.issue)} from your balance. Anyone holding it can enroll devices with these grants until it is used up, expires or you revoke it, so treat it as a secret.`),
    h('span', { class: 'muted small' }, `Free to create; each device that enrolls costs ${usd(state.config.prices.issue)}.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      let grants;
      try { grants = JSON.parse(field(form, 'grants')); } catch { reveal(created, notice('error', 'The grants are not valid JSON.')); return; }
      const problems = validateGrants(grants);
      if (problems.length) { reveal(created, notice('error', h('strong', {}, 'The grants are not valid: '), h('ul', {}, problems.map(p => h('li', {}, p))))); return; }
      const aud = [...form.querySelectorAll('input[name="aud"]:checked')].map(i => i.value);
      try {
        const token = await api('/api/v1/enrollment-tokens', { method: 'POST', body: { name: field(form, 'name'), aud, grants, max_uses: Number(field(form, 'max_uses')), expires_in_days: Number(field(form, 'days')), lifetime_seconds: Math.round(Number(field(form, 'lifetime_days')) * 86400) } });
        replace(view, await tokens());
        reveal($('#new-token'), notice('warn', h('p', {}, h('strong', {}, 'Copy this token now. '), 'It is shown once. Anyone holding it can enroll devices with these grants, charged to your balance, until it is used up, expires or you revoke it.'),
          h('div', { class: 'secret', id: 'token-secret' }, token.token), h('div', { class: 'actions' }, withHelp(copyButton('Copy token', () => token.token), 'Copies the token, to put where your devices read it at setup. Keep it secret; it cannot be shown again.')),
          h('p', { class: 'small' }, 'On each device: ', h('code', {}, 'DBA_ENROLLMENT_TOKEN=<token> dba enroll --name <device>'), ', or in a browser ', h('code', {}, 'dba.enroll({}, { enrollmentToken })'), '.')));
      } catch (error) { reveal(created, errorBox(error)); }
    });
  });
  const revokeHelp = hint(h('strong', {}, 'Revoke'), ': no more devices can enroll with that token. Devices already enrolled keep their credentials; revoke them on the Devices page if needed. Free, and it cannot be undone.');
  const rows = data.items.map(t => [
    h('strong', {}, t.name), h('span', { class: 'small' }, t.template.aud.join(', ')), `${num(t.uses)} / ${num(t.max_uses)}`, date(t.expires_at), badge(t.state === 'active' ? 'active' : 'revoked', t.state.replace('_', ' ')),
    t.state === 'active' ? confirmButton('Revoke', `Revoke “${t.name}”? Devices already enrolled keep their credentials.`, async () => {
      await api(`/api/v1/enrollment-tokens/${enc(t.id)}`, { method: 'DELETE' });
      flash('success', `Revoked ${t.name}.`); await render();
    }, { describedBy: revokeHelp }) : ''
  ]);
  return [
    h('h1', {}, 'Enrollment tokens'),
    pageIntro({
      what: 'Create and revoke enrollment tokens: one approval that covers a set of devices.',
      why: 'Use one to set up a fleet, such as servers, CI runners or kiosks. A token carries the audiences and grants you choose, for a number of devices, for a limited time. Each device still makes its own key and enrolls with the token instead of waiting for you to approve it.',
      more: [
        `Creating a token is free and is announced in your security notices; each device that enrolls is charged ${usd(state.config.prices.issue)}, like any other issue. Grants with devicebasedauth.org permissions (dba:*) need a recent sign-in. At most 50 tokens can be active.`,
        h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/fleet-token.html' }, 'Enrollment token (fleets)'), ' and ', h('a', { href: '/docs/concepts/enrollment.html' }, 'Enrollment'), '.')
      ]
    }),
    created,
    rows.length ? [h('p', { class: 'small' }, revokeHelp), table(['Name', 'Audiences', 'Used', 'Expires', 'State', ''], rows, { class: 'token-list' })] : h('p', { class: 'muted' }, 'No enrollment tokens yet.'),
    h('h2', {}, 'Create an enrollment token'), form
  ];
}
