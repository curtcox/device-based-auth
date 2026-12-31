/**
 * Two devices that are both signed in (spec/pairing.md §4.1): one reads the other's code, both say
 * which account they are in, and the person chooses the one to use on both. Either there is nothing to
 * do, or one device joins the other's account by the usual pairing, or the page says why not.
 */
import { api } from './api.js';
import { h, notice, replace, dl } from './html.js';
import { buttonHelp, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { actingAccount, signedInAccounts } from './auth.js';
import { accountHere } from './accounts-here.js';
import { accountNow } from './move-account.js';
import { joinAccount } from './pair-new.js';
import { neitherHasIt } from './pair-neither.js';
import { LOOK_TIMEOUT_MS, repeat, signedIn as call } from './pair-code.js';
import { signedInHere } from './signed-in-here.js';

const mono = id => h('span', { class: 'mono' }, id);
const look = code => call('/status', { code }, { timeoutMs: LOOK_TIMEOUT_MS });
const otherName = ({ by }) => (by ? `“${by}”` : 'The other device');
/** Names listed; an account may have many more devices. */
const NAMED = 5;

/** The names of the devices in use on this account. */
export async function devicesInUse() {
  const { items } = await api('/api/v1/devices').catch(() => ({ items: [] }));
  return items.filter(device => device.credentials.some(c => c.state === 'active')).map(device => device.name);
}

/** The account this device is in, with what its owner may know it by. What cannot be read is left out. */
async function thisSide() {
  const [now, devices] = await Promise.all([accountNow().catch(() => ({ account: actingAccount() })), devicesInUse()]);
  const sites = Object.keys(accountHere(now.account)?.sites ?? {}); const names = devices.map(name => name || 'Unnamed device');
  return { ...now, facts: [
    ['This device is in', h('strong', { class: 'mono', id: 'pair-mine' }, now.account)],
    now.balance ? ['Its balance', now.balance] : null,
    names.length ? ['Its devices', names.slice(0, NAMED).join(', ') + (names.length > NAMED ? ` and ${names.length - NAMED} more` : '')] : null,
    now.opens?.length ? ['Also opens with', now.opens.join(', ')] : null,
    sites.length ? ['Used here for', sites.slice(0, NAMED).join(', ')] : null
  ].filter(Boolean) };
}

const bothSides = (mine, other) => dl([...mine.facts, ['The other device is in', ['an account ending in ', h('strong', { class: 'mono', id: 'pair-theirs' }, other.account_ending), h('div', { class: 'small muted' }, `${otherName(other)} shows what that account holds on its own screen.`)]]]);

const neither = () => h('details', { id: 'pair-need-another' }, h('summary', {}, 'Neither is the account you need?'), neitherHasIt());
const notMerged = () => h('details', { id: 'pair-not-merged' }, h('summary', {}, 'Why can the two accounts not become one?'),
  h('p', {}, 'Every credential and API key is made for one account, and sites know you by its id, so none of them can be handed to another. What you can choose is which account each device is in, and which one a Google or GitHub sign-in opens. The account you stop using keeps everything it has; its balance can be ', h('a', { href: '/docs/accounts.html#move-balance' }, 'moved on tally'), '.'));

/** Both are in one account: nothing to do, and what else may be wrong. */
const sameAccount = (mine, again) => [notice('success', h('span', { id: 'pair-same' }, h('strong', {}, 'Both devices are in the same account already. '), 'There is nothing to change.')), dl(mine.facts),
  h('p', {}, 'If a page still says this is the wrong account, it needs one that neither device is using now.'), signedInAccounts().length > 1 ? signedInHere() : null, neither(), again()];

/** This browser may be in the other account as well, and only use another one in this tab. */
function hereAlready({ account_ending }) {
  if (!signedInAccounts().some(one => !one.here && one.account.endsWith(account_ending))) return null;
  return notice('info', h('span', { id: 'pair-here-too' }, h('strong', {}, `This browser is signed in to an account ending in ${account_ending} too. `), 'If that is the one, just use it here:'), signedInHere());
}

/** The two ways this browser can join the other account, as buttons with their hints. */
function waysToJoin(box, { code, comparison, mine, ending, onSignedIn }) {
  const join = moving => () => joinAccount(box, { code, comparison, moving, onSignedIn });
  const add = h('button', { type: 'button', id: 'pair-add-here', onclick: join(false) }, 'Use the other account here too');
  const move = h('button', { type: 'button', class: 'secondary', id: 'pair-move-here', onclick: join(true) }, 'Move this browser to the other account');
  const buttons = [[add, ['Adds this browser to the account ending in ', mono(ending), ', once the other device approves. It stays in ', mono(mine.account), ' too, and you can switch between them.']]];
  if (!mine.only) buttons.push([move, ['Joins the account ending in ', mono(ending), ' in the same way, and then leaves ', mono(mine.account), ', which keeps its balance and data.']]);
  return { buttons, stuck: mine.only ? h('p', { id: 'pair-cannot-move' }, 'This browser cannot leave ', mono(mine.account), ' yet, because nothing else opens it: you would be locked out. To leave it, first make recovery codes or add a passkey on its ', h('a', { href: '/app.html#gates' }, 'Gates page'), '.') : null };
}

/** Buttons side by side, and what each does below them. */
const choice = buttons => [h('div', { class: 'actions' }, buttons.map(([button]) => button)), buttonHelp(buttons)];

/**
 * This device read the code of another that is signed in too.
 * @param {HTMLElement} box drawn into, once the server has compared the two
 * @param {{ code: string, approve: (code: string) => void, again: (label?: string) => HTMLElement, onSignedIn: (joined: any) => void }} side
 *   approve: this device's side of adding the one that read this code; again: the way to start over;
 *   onSignedIn: this browser joined the other account (joinAccount)
 */
export async function compareAccounts(box, { code, approve, again, onSignedIn }) {
  const other = await call('/compare', { code });
  const mine = await thisSide();
  if (other.same_account) { replace(box, sameAccount(mine, again)); return; }
  const out = h('div', {});
  const bring = h('button', { type: 'button', class: 'secondary', id: 'pair-bring', onclick: async () => {
    bring.disabled = true;
    try { waitForOther(box, { invited: await call('/invite', { code, comparison: other.comparison }), mine, other, approve, again }); } catch (error) { replace(out, errorNotice(error)); bring.disabled = false; }
  } }, 'Use this account on the other device');
  const { buttons, stuck } = waysToJoin(box, { code, comparison: other.comparison, mine, ending: other.account_ending, onSignedIn });
  replace(box, h('h3', { id: 'pair-different' }, 'The two devices are in different accounts'), hereAlready(other), bothSides(mine, other),
    h('p', {}, h('strong', {}, 'Which account do you want on both devices? '), 'What each screen says about its account tells you which is which.'),
    choice([...buttons, [bring, ['Asks the other device to join ', mono(mine.account), '. You approve it here.']]]), stuck, out, notMerged(), neither());
}

/** The other device was asked to join this account: wait until its owner agrees there, then approve here. */
function waitForOther(box, { invited, mine, other, approve, again }) {
  replace(box, h('div', { id: 'pair-invited', role: 'status' }, h('p', {}, h('strong', {}, 'Now go on with the other device. '), `${otherName(other)} asks whether to join `, mono(mine.account), '. Agree there, and then approve it here.')), again('Start again'));
  repeat(box.firstChild, invited.interval * 1000, async () => {
    const { status } = await look(invited.code);
    if (status === 'read') approve(invited.code);
    else if (status !== 'open') replace(box, notice('warn', 'The other device did not answer in time. Nothing was changed.'), again('Start again'));
    return status !== 'open';
  });
}

/**
 * Another signed-in device read the code this one shows: say what each is in, and follow what is
 * chosen there. Takes what compareAccounts takes, and `other`: the pairing's status.
 */
export async function wasCompared(box, { code, other, approve, again, onSignedIn }) {
  const mine = await thisSide();
  if (other.same_account) { replace(box, sameAccount(mine, again)); return; }
  const next = h('div', { class: 'stack', id: 'pair-choose-there', role: 'status' }, h('p', {}, h('strong', {}, 'Choose on the other device which account to use on both. '), 'This screen goes on by itself.'));
  const stop = h('button', { type: 'button', class: 'secondary', id: 'pair-stop', onclick: async () => { stop.disabled = true; await call('/deny', { code }).catch(() => {}); replace(box, notice('info', 'Stopped. Nothing was changed.'), again()); } }, 'Stop');
  replace(box, h('h3', { id: 'pair-different' }, 'The two devices are in different accounts'), hereAlready(other), bothSides(mine, other), next,
    h('div', { class: 'actions' }, withHelp(stop, 'Ends this without changing anything. Press it if you did not just read this code with a device of yours.')), notMerged(), neither());
  repeat(next, 2000, async () => {
    const state = await look(code);
    if (state.status === 'read') { approve(code); return true; }
    if (state.status !== 'compared') { replace(box, notice('warn', 'This comparison is over. Nothing was changed.'), again()); return true; }
    if (!state.invite) return false;
    const { buttons, stuck } = waysToJoin(box, { code: state.invite, mine, ending: other.account_ending, onSignedIn });
    replace(next, h('p', { id: 'pair-asked' }, h('strong', {}, `${otherName(other)} asks this browser to join its account. `), 'Agree only if that device is yours and in front of you.'), choice(buttons), stuck);
    return true;
  });
}
