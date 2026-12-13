/**
 * Certificate authorities page (task B6, done/customer_ca_mtls.md §7): the account's own CAs for
 * device client certificates. Create one (devicebasedauth.org makes and keeps its key), download
 * its CSR to sign in your PKI, paste the signed chain, see what it issued, delete it.
 */
import { api } from './api.js';
import { h, replace, date, copyButton, table, field, splitList, money, num } from './html.js';
import { enc, flash, errorBox, confirmButton, busy, render, state } from './dashboard.js';

const STATES = { pending: 'Waiting for its signed certificate', active: 'Active', expired: 'Certificate expired' };
const until = ca => ca.not_after ? date(ca.not_after * 1000) : '—';

const download = (name, text) => h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/pkcs10' })), download: name, class: 'button secondary', id: 'download-csr' }, 'Download CSR');

/** Paste the chain your PKI signed (the CA certificate first, then its parents). */
function uploadForm(ca) {
  const result = h('div', { id: 'ca-upload-result' });
  const form = h('form', { class: 'stack', id: 'ca-upload-form' },
    h('label', {}, 'Signed chain (PEM)', h('span', { class: 'hint' }, ' — the CA certificate you signed first, then its parents'),
      h('textarea', { name: 'chain', rows: 8, spellcheck: 'false', placeholder: '-----BEGIN CERTIFICATE-----\n…', required: true })),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, ca.state === 'pending' ? 'Upload chain' : 'Upload renewed chain'),
      h('span', { class: 'muted small' }, `${money(state.config.prices.ca_upload)}, with a year of the CA's record; a refused chain costs nothing. Needs a recent sign-in.`)));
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
    h('p', { class: 'muted small' }, h('span', { class: 'mono' }, ca.id), ` · ${STATES[ca.state]} · ${num(ca.issued)} certificates issued · made ${date(ca.created_at)}`),
    ca.audiences.length ? h('p', {}, `Issues only to credentials for ${ca.audiences.join(', ')}.`) : null,
    h('h2', {}, '1. Sign its request'),
    h('p', {}, 'Sign this CSR as a CA (CA:TRUE, pathlen 0) with your root or intermediate. The key stays sealed at devicebasedauth.org; yours never comes here. With OpenSSL 3: ',
      h('code', { class: 'small' }, 'openssl x509 -req -in ca.csr -CA root.crt -CAkey root.key -days 365 -copy_extensions copy -out ca.crt')),
    h('div', { class: 'actions' }, download(`${ca.id}.csr`, ca.csr), copyButton('Copy CSR', () => ca.csr, { id: 'copy-csr' })),
    h('h2', {}, '2. Upload the signed chain'),
    ca.chain.length
      ? table(['Certificate', 'Issued by', 'Until', 'SHA-256'], ca.chain.map(c => [c.subject, c.issuer, date(c.not_after * 1000), h('span', { class: 'mono small' }, `${c.sha256.slice(0, 16)}…`)]), { id: 'ca-chain' })
      : h('p', { class: 'muted', id: 'ca-chain' }, 'No certificate yet.'),
    uploadForm(ca),
    h('h2', {}, '3. Certificates for devices'),
    h('p', {}, 'A device of this account asks POST /api/v1/certificate with { "ca": "', h('span', { class: 'mono' }, ca.id), '" }, or from the CLI: '),
    h('div', { class: 'actions' }, h('code', {}, command), copyButton('Copy', () => command, { id: 'copy-ca-command' })),
    h('p', { class: 'hint' }, 'Your mTLS server trusts your root, not devicebasedauth.org\'s bundle. ', h('a', { href: '/docs/certificates.html' }, 'mTLS with your own PKI')),
    h('h2', {}, 'Delete'),
    h('p', { class: 'muted small' }, 'Deleting destroys the key. Certificates it issued expire within a day.'),
    confirmButton('Delete certificate authority', `Delete “${ca.label}” and destroy its key?`, async () => {
      await api(`/api/v1/cas/${enc(ca.id)}`, { method: 'DELETE' });
      flash('success', `Deleted ${ca.label}.`);
      location.hash = '#cas';
    })
  ];
}

function createForm() {
  const result = h('div', { id: 'new-ca-result' });
  const form = h('form', { class: 'stack', id: 'ca-create-form' },
    h('label', {}, 'Label', h('input', { name: 'label', placeholder: 'Fleet devices', maxlength: 100, required: true })),
    h('label', {}, 'Common name', h('span', { class: 'hint' }, ' — optional; the CA certificate\'s CN, "<label> (DBA)" if empty'), h('input', { name: 'cn', maxlength: 64 })),
    h('label', {}, 'Only for sites', h('span', { class: 'hint' }, ' — optional; audiences, comma-separated'), h('input', { name: 'audiences', placeholder: 'mqtt.example.com' })),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, 'Create certificate authority'), h('span', { class: 'muted small' }, `${money(state.config.prices.ca_create)}, with a year of its record. Needs a recent sign-in.`)));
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
    h('p', { class: 'muted' }, 'Your own certificate authorities for device client certificates (mTLS). Your PKI signs each one; devices then get certificates that chain to your root, which your brokers and load balancers trust instead of devicebasedauth.org\'s. ',
      h('a', { href: '/docs/certificates.html' }, 'How it works')),
    data.items.length
      ? table(['Label', 'State', 'Until', 'Issued', ''], data.items.map(ca => [h('a', { href: `#cas/${enc(ca.id)}` }, ca.label), STATES[ca.state], until(ca), num(ca.issued), h('span', { class: 'mono small' }, ca.id)]), { id: 'ca-list' })
      : h('p', { class: 'muted' }, 'No certificate authorities yet.'),
    h('h2', {}, 'Create one'), createForm()
  ];
}
