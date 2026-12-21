/**
 * Taking over a site another account registered (src/api/audience-takeover.js): the offer and this
 * account's own requests on the Audiences page, and the notice an owner sees on every page.
 */
import { api } from './api.js';
import { h, usd, date, notice } from './html.js';
import { withHelp, hint } from './help.js';
import { state, enc, flash, errorBox, confirmButton, busy, refreshStrip, render, reveal } from './dashboard.js';

const pathOf = name => `/api/v1/audience-takeovers/${enc(name)}`;
const checkPrice = () => state.config.prices.read;
const movePrice = () => checkPrice() + state.config.prices.audience;
const NOTICES = 3;
const askPrice = () => movePrice() + NOTICES * state.config.prices.notice;

const PROOF_PROBLEMS = {
  missing: 'The site does not publish the proof yet.', unreachable: 'The site did not answer.',
  http_error: 'The site answered with an error or a redirect.', invalid_document: 'What the site publishes is not a current proof.',
  account_mismatch: 'The proof the site publishes names another account.', hostname_mismatch: 'The proof the site publishes is for another domain.',
  invalid_or_expired_challenge: 'The proof the site publishes has expired: each one works for 15 minutes.'
};

const done = async text => { await refreshStrip(); await render(); flash('success', text); };

/** Ask for the site, or finish taking it, and show in `out` what to do next. */
async function takeOver(name, out) {
  const result = await api(pathOf(name), { method: 'POST' });
  if (result.outcome === 'moved') return done(`${name} now belongs to this account. Check its settings below.`);
  if (result.outcome === 'waiting') return done(`Asked for ${name}. Its owner was told, and you can take it from ${date(result.takeover.due_at)}.`);
  await refreshStrip();
  const proof = await api(`/api/v1/audiences/${enc(name)}/domain-proof`, { method: 'POST' });
  return reveal(out, notice('warn', h('p', {}, h('strong', {}, `${PROOF_PROBLEMS[result.reason] ?? 'The domain is not proven.'} `), 'Publish this JSON at ', h('code', {}, proof.url), ' within 15 minutes, then press the button again:'),
    h('pre', { class: 'code' }, JSON.stringify(proof.document, null, 2))));
}

function takeOverButton(name, out, label, help) {
  const button = h('button', { type: 'button', class: 'secondary', dataset: { action: 'take-over' } }, label);
  const box = h('div', { class: 'actions' }, withHelp(button, help));
  button.addEventListener('click', () => busy(box, async () => { try { await takeOver(name, out); } catch (error) { reveal(out, errorBox(error)); } }));
  return box;
}

/** For a site registered to another account: how the person who runs it can get it. */
export function takeoverOffer(name) {
  const out = h('div', { 'aria-live': 'polite' });
  return h('details', { class: 'takeover-offer' }, h('summary', {}, 'I run this site'),
    h('p', {}, `If you run ${name} and cannot use the account that registered it, you can move it to this account. You prove that you run the domain, its owner is told and may refuse for 7 days, and then you prove it once more.`),
    takeOverButton(name, out, `Take over for ${usd(askPrice())}`,
      `Checks the proof the site publishes, shows you what to publish if there is none, and tells the owner once there is. Charges ${usd(checkPrice())} for a check that fails, ${usd(askPrice())} for one that starts the 7 days, and ${usd(movePrice())} when you finish.`), out);
}

const OWN = {
  waiting: t => `Its owner was told and may refuse. You can take it from ${date(t.due_at)} until ${date(t.expires_at)}.`,
  ready: t => `${t.allowed_at ? 'Its owner agreed' : 'The wait is over'}. Publish a new proof and finish before ${date(t.expires_at)}.`,
  refused: t => `Its owner refused. Nobody can ask for it again before ${date(t.again_at)}.`,
  withdrawn: t => `You withdrew this. It can be asked for again from ${date(t.again_at)}.`
};

/** The sites this account asked to take over, or null when there are none. */
export function ownTakeovers(items) {
  const mine = items.filter(t => t.to === state.accountInfo.account);
  if (!mine.length) return null;
  return h('section', { id: 'own-takeovers' }, h('h2', {}, 'Sites you asked to take over'), mine.map(t => {
    const out = h('div', { 'aria-live': 'polite' });
    const running = t.state === 'waiting' || t.state === 'ready';
    return h('div', { class: 'panel', dataset: { takeover: t.name } }, h('h3', {}, t.name), h('p', {}, OWN[t.state]?.(t) ?? ''),
      t.state === 'ready' ? takeOverButton(t.name, out, `Finish for ${usd(movePrice())}`,
        `Checks the proof again and moves ${t.name} here, with its actions and settings. The old owner’s webhook, address lists, server keys and credentials for it stop working. Shows a new proof to publish if there is none. Charges ${usd(movePrice())}, or ${usd(checkPrice())} if the check fails.`) : null,
      running ? confirmButton('Withdraw', `Withdraw your request for ${t.name}?`, async () => { await api(pathOf(t.name), { method: 'DELETE' }); await done(`Withdrew the request for ${t.name}.`); },
        { help: 'Ends this request. The site stays with its owner, and what you paid is not returned.' }) : null, out);
  }));
}

/** What the owner sees on every dashboard page while another account asks for one of its sites. */
export function takeoverWarning({ audience, to, due_at, allowed_at }) {
  const refuseHelp = hint(`Refuse if you still run ${audience} or do not know who asks. The site stays yours, and nobody can ask for it again for 7 days.`);
  const handHelp = hint('Hand it over only if you know that this account is meant to have the site. It does not have to wait any longer, and you cannot take the site back yourself.');
  return notice('warn', h('span', { class: 'takeover-warning', dataset: { audience } },
    h('strong', {}, `Another account asks to take over ${audience}. `), 'The account ', h('code', {}, to), ` proved that it runs the domain. `,
    allowed_at ? 'You agreed, so it can take the site at any time.' : `From ${date(due_at)} it can take the site.`,
    ` Every credential your account issued for ${audience} is then revoked. If you gave the domain away, do nothing.`),
  h('div', { class: 'actions' },
    confirmButton('Refuse', `Keep ${audience} in this account?`, async () => { await api(pathOf(audience), { method: 'DELETE' }); await done(`Refused: ${audience} stays in this account.`); }, { describedBy: refuseHelp }),
    allowed_at ? null : confirmButton('Hand it over now', `Let ${to} have ${audience} at once?`, async () => { await api(`${pathOf(audience)}/allow`, { method: 'POST' }); await done(`${to} can now take ${audience}.`); }, { describedBy: handHelp })),
  refuseHelp, allowed_at ? null : handHelp);
}
