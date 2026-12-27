/**
 * The "Changes waiting for you" section of the Approvals page (src/api/change-requests.js): exact
 * account changes a device or API key asked for and may not make itself. The approval names the
 * digest of the change shown here, so a change altered since cannot be approved by mistake. Names
 * and summaries come from the caller: h() sets them as text, never as HTML.
 */
import { api } from './api.js';
import { h, replace, relative, badge, table } from './html.js';
import { enc, flash, flashError, errorBox } from './dashboard.js';
import { helpId, describe } from './help.js';
import { assertPasskeys, finishPasskey } from './register-passkey.js';

const OUTCOME = { approved: 'Approved, being made', applying: 'Being made', applied: 'Made', denied: 'Denied', failed: 'Approved, but it could not be made', expired: 'Expired' };

const mapLink = (lat, lon, text) => h('a', { href: `https://www.openstreetmap.org/?mlat=${enc(lat)}&mlon=${enc(lon)}`, target: '_blank', rel: 'noopener noreferrer' }, text);
/** An area in words, with links to a map. */
export const areaLine = a => a.polygon
  ? ['corners ', a.polygon.flatMap((p, i) => [i ? ', ' : '', mapLink(p.lat, p.lon, `${p.lat},${p.lon}`)])]
  : [mapLink(a.lat, a.lon, `${a.lat},${a.lon}`), ` within ${a.radius_m} m`];

/** Every entry a named list would hold after a list_replace, since its summary counts all but a few. */
function wholeList({ kind, params }) {
  if (kind !== 'list_replace') return null;
  const lines = params.areas?.map(areaLine) ?? params.windows?.map(w => `${w.days?.join(', ') ?? 'daily'} ${w.from}–${w.to}`) ?? params.cidrs ?? [];
  return h('details', { class: 'small' }, h('summary', {}, `The whole list after this change (${lines.length})`),
    params.tz ? h('p', {}, `Times in ${params.tz}`) : null, h('ul', { class: 'mono' }, lines.map(line => h('li', {}, line))));
}

export function changesSection(current) {
  const box = h('div', { id: 'change-list' });
  const item = (name, text) => h('li', { id: helpId() }, h('strong', {}, name), ': ', text);
  const approveHelp = item('Approve change', 'makes exactly the change written in its row, at once. Approve only if you expected it from that device or key. For a passkey, this browser then asks you to make it. You confirm it is you first if you have not lately, and the device that asked cannot approve it.');
  const denyHelp = item('Deny change', 'refuses it for good. The device or key is told no; it can ask again, which makes a new row.');
  const load = async () => {
    let data;
    try { data = await api('/api/v1/change-requests'); } catch (error) { replace(box, errorBox(error)); return; }
    if (!current()) return;
    if (!data.items.length) { replace(box, h('p', { class: 'muted' }, 'No device or API key has asked for a change.')); return; }
    const waiting = data.items.some(c => c.status === 'pending');
    replace(box, waiting ? h('ul', { class: 'button-help' }, approveHelp, denyHelp) : null, table(['Asked by', 'Change', 'Requested', 'Status'], data.items.map(c => [
      [h('strong', {}, c.requester.name), h('div', { class: 'small mono' }, c.requester.id)],
      [c.summary, wholeList(c), c.error ? h('div', { class: 'small muted' }, c.error.message) : null],
      relative(Math.floor(c.created_at / 1000)),
      c.status === 'pending'
        ? h('div', { class: 'stack small', dataset: { change: c.id } }, h('div', { class: 'muted' }, `Expires ${relative(Math.floor(c.expires_at / 1000))}`),
          h('div', { class: 'actions' },
            describe(h('button', { type: 'button', class: 'small', onclick: () => decide(c, 'approve') }, 'Approve change'), approveHelp),
            describe(h('button', { type: 'button', class: 'secondary small', onclick: () => decide(c, 'deny') }, 'Deny change'), denyHelp)))
        : [badge(c.status === 'applied' ? 'approved' : c.status), h('div', { class: 'small muted' }, OUTCOME[c.status])]
    ])));
  };
  const decide = async (change, verb) => {
    const passkey = verb === 'approve' && change.params.kind === 'webauthn';
    try {
      if (passkey) assertPasskeys();
      const done = await api(`/api/v1/change-requests/${enc(change.id)}/${verb}`, { method: 'POST', body: { digest: change.digest } });
      // Approving a passkey registers it here: the browser asks for it now.
      if (passkey && done.setup) await finishPasskey(api, { ...done.result, setup: done.setup });
      if (done.status === 'failed') flash('error', `Approved, but it could not be made: ${done.error.message}`);
      else flash('success', verb === 'deny' ? 'Change denied.' : `Change made: ${change.summary}.`);
    } catch (error) { flashError(error, () => decide(change, verb)); }
    await load();
  };
  return { box, load };
}
