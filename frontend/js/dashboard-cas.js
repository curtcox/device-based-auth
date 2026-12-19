/**
 * Certificate authorities page (task B6, done/customer_ca_mtls.md §7): the account's own CAs for
 * device client certificates. Create one (devicebasedauth.org makes and keeps its key), download
 * its CSR to sign in your PKI, paste the signed chain, see what it issued, delete it.
 */
import { api } from './api.js';
import { h, replace, date, copyButton, table, field, splitList, money, num } from './html.js';
import { enc, flash, errorBox, confirmButton, busy, render, state } from './dashboard.js';
import { pageIntro, labeled, withHelp } from './help.js';

const STATES = { pending: 'Waiting for its signed certificate', active: 'Active', expired: 'Certificate expired' };
const until = ca => ca.not_after ? date(ca.not_after * 1000) : '—';

const download = (name, text) => h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/pkcs10' })), download: name, class: 'button secondary', id: 'download-csr' }, 'Download CSR');

/** Paste the chain your PKI signed (the CA certificate first, then its parents). */
function uploadForm(ca) {
  const result = h('div', { id: 'ca-upload-result' });
  const form = h('form', { class: 'stack', id: 'ca-upload-form' },
    labeled('Signed chain (PEM)', h('textarea', { name: 'chain', rows: 8, spellcheck: 'false', placeholder: '-----BEGIN CERTIFICATE-----\n…', required: true }),
      'The CA certificate your root or intermediate signed from this CSR first, then its parents (up to 5), as PEM. Paste a renewed one before the current certificate expires.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, ca.state === 'pending' ? 'Upload chain' : 'Upload renewed chain'),
      `Checks the chain and makes the CA active until its certificate expires${ca.state === 'pending' ? '' : ', replacing the chain it has now'}. Costs ${money(state.config.prices.ca_upload)}, with a year of the CA's record; a refused chain costs nothing. Needs a recent sign-in.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const saved = await api(`/api/v1/cas/${enc(ca.id)}/certificate`, { method: 'PUT', body: { chain: field(form, 'chain') } });
        flash('success', `${saved.label} is active until ${until(saved)} (${money(saved.cost_microdollars)}).`);
        await render();
      } catch (error) { replace(result, errorBox(error)); }
    });
  });
  return [result, form];
}

/** One CA: its state, CSR, chain, how devices use it, and delete. */
async function caView(id) {
  const ca = await api(`/api/v1/cas/${enc(id)}`);
  const command = `dba certificate --ca ${ca.id}`;
  return [
    h('p', {}, h('a', { href: '#cas' }, '← Certificate authorities')),
    h('h1', { id: 'ca-title' }, ca.label),
    pageIntro({
      what: 'One certificate authority: get its signing request (CSR) signed by your PKI, upload the signed chain, see how devices get certificates from it, or delete it.',
      why: 'Follow the three steps below once to make it active, and come back to upload a renewed chain before its certificate expires; until then devices cannot get certificates from it.',
      more: h('p', {}, 'Its private key is made and kept sealed at devicebasedauth.org; your root\'s key never comes here. ', h('a', { href: '/docs/certificates.html' }, 'mTLS with your own PKI'), '.')
    }),
    h('p', { class: 'muted small' }, h('span', { class: 'mono' }, ca.id), ` · ${STATES[ca.state]} · ${num(ca.issued)} certificates issued · made ${date(ca.created_at)}`),
    ca.audiences.length ? h('p', {}, `Issues only to credentials for ${ca.audiences.join(', ')}.`) : null,
    h('h2', {}, '1. Sign its request'),
    h('p', {}, 'Sign this CSR as a CA (CA:TRUE, pathlen 0) with your root or intermediate. The key stays sealed at devicebasedauth.org; yours never comes here. With OpenSSL 3: ',
      h('code', { class: 'small' }, 'openssl x509 -req -in ca.csr -CA root.crt -CAkey root.key -days 365 -copy_extensions copy -out ca.crt')),
    h('div', { class: 'actions' }, withHelp(download(`${ca.id}.csr`, ca.csr), 'Saves the CSR as a file for your CA tooling.'), withHelp(copyButton('Copy CSR', () => ca.csr, { id: 'copy-csr' }), 'Copies the CSR (PEM) to paste into your CA tooling instead.')),
    h('h2', {}, '2. Upload the signed chain'),
    ca.chain.length
      ? table(['Certificate', 'Issued by', 'Until', 'SHA-256'], ca.chain.map(c => [c.subject, c.issuer, date(c.not_after * 1000), h('span', { class: 'mono small' }, `${c.sha256.slice(0, 16)}…`)]), { id: 'ca-chain' })
      : h('p', { class: 'muted', id: 'ca-chain' }, 'No certificate yet.'),
    uploadForm(ca),
    h('h2', {}, '3. Certificates for devices'),
    h('p', {}, 'A device of this account asks POST /api/v1/certificate with { "ca": "', h('span', { class: 'mono' }, ca.id), '" }, or from the CLI: '),
    h('div', { class: 'actions' }, h('code', {}, command), withHelp(copyButton('Copy', () => command, { id: 'copy-ca-command' }), 'Copies the command a device runs to get a client certificate from this CA.')),
    h('p', { class: 'hint' }, 'Your mTLS server trusts your root, not devicebasedauth.org\'s bundle. ', h('a', { href: '/docs/certificates.html' }, 'mTLS with your own PKI')),
    h('h2', {}, 'Delete'),
    h('p', { class: 'muted small' }, 'Deleting destroys the key. Certificates it issued expire within a day.'),
    confirmButton('Delete certificate authority', `Delete “${ca.label}” and destroy its key?`, async () => {
      await api(`/api/v1/cas/${enc(ca.id)}`, { method: 'DELETE' });
      flash('success', `Deleted ${ca.label}.`);
      location.hash = '#cas';
    }, { help: [h('strong', {}, 'Cannot be undone. '), 'The key is destroyed, so devices can get no more certificates from it, and those it issued expire within a day: after that your servers refuse those devices until they get certificates from another CA. Needs a recent sign-in.'] })
  ];
}

function createForm() {
  const result = h('div', { id: 'new-ca-result' });
  const form = h('form', { class: 'stack', id: 'ca-create-form' },
    labeled('Label', h('input', { name: 'label', placeholder: 'Fleet devices', maxlength: 100, required: true }), 'Your name for the CA, shown here.'),
    labeled('Common name', h('input', { name: 'cn', maxlength: 64 }), 'Optional: the name (CN) in the CA certificate, which your servers and their logs show. Empty uses "<label> (DBA)".'),
    labeled('Only for sites', h('input', { name: 'audiences', placeholder: 'mqtt.example.com' }), 'Optional: sites (audiences), comma-separated. Set, the CA issues certificates only to devices whose credentials are for one of them; empty, to any of your devices.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Create certificate authority'), `Makes the CA's key and its signing request, for your PKI to sign next. Costs ${money(state.config.prices.ca_create)}, with a year of its record. Up to 10 per account. Needs a recent sign-in.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const cn = field(form, 'cn').trim();
        const audiences = splitList(field(form, 'audiences'));
        const created = await api('/api/v1/cas', { method: 'POST', body: { label: field(form, 'label'), ...(cn ? { subject: { cn } } : {}), ...(audiences.length ? { audiences } : {}) } });
        flash('success', `Created ${created.label} (${created.id}) for ${money(created.cost_microdollars)}. Sign its CSR next.`);
        location.hash = `#cas/${created.id}`;
      } catch (error) { replace(result, errorBox(error)); }
    });
  });
  return [result, form];
}

/** The page: every CA, or one when the route names it (#cas/ca_…). */
export async function casView(id) {
  if (id) return caView(id);
  const data = await api('/api/v1/cas');
  return [
    h('h1', { id: 'cas' }, 'Certificate authorities'),
    pageIntro({
      what: 'Make your own certificate authorities for device client certificates (mTLS), and select one to set it up, renew it or delete it.',
      why: 'Use one when your brokers and load balancers should trust devices through your own root instead of devicebasedauth.org\'s bundle. Your PKI signs each CA once; devices then get short-lived certificates that chain to your root.',
      more: h('p', {}, 'devicebasedauth.org makes and keeps each CA\'s key; your root\'s key never comes here. ', h('a', { href: '/docs/certificates.html' }, 'How it works'), ', and ', h('a', { href: '/pricing.html' }, 'pricing'), '.')
    }),
    data.items.length
      ? table(['Label', 'State', 'Until', 'Issued', ''], data.items.map(ca => [h('a', { href: `#cas/${enc(ca.id)}` }, ca.label), STATES[ca.state], until(ca), num(ca.issued), h('span', { class: 'mono small' }, ca.id)]), { id: 'ca-list' })
      : h('p', { class: 'muted' }, 'No certificate authorities yet.'),
    h('h2', {}, 'Create one'), createForm()
  ];
}
