/**
 * The part of a site's sign-in consent page for what it asks to know about the person: a name, a
 * verified email address, a GitHub login. Each is shown exactly as it would be sent and is sent
 * only when ticked (src/durable-objects/account/shared-claims.js checks it again). This browser
 * remembers the choice for each site; the server keeps none of it.
 */
import { api } from './api.js';
import { getConfig } from './auth.js';
import { h } from './html.js';
import { checkLabel, labeled, hint } from './help.js';
import { store } from './storage.js';

const keyFor = site => `dba-share:${site}`;
function remembered(site) { try { return JSON.parse(store()?.getItem(keyFor(site))) || {}; } catch { return {}; } }
function remember(site, share) { try { store()?.setItem(keyFor(site), JSON.stringify(share)); } catch { /* storage is full or off: ask again next time */ } }

const VERIFIED_BY = { verified: 'devicebasedauth.org checked that you receive mail there', clerk: 'the sign-in service checked it when you signed in with Google or GitHub' };
const strong = text => [' ', h('strong', {}, text)];
/** A line for something the site asked for that the account does not have, and where to add it, if it can be. */
const missing = (what, where, link) => ({ el: h('p', { class: 'small' }, `It also asks for your ${what}. Your account has none, so it is not sent.`,
  where ? [' To share one, add it on the ', h('a', { href: `/app.html#${link}`, target: '_blank', rel: 'noopener' }, `${where} page`), ' and load this page again.'] : null) });

/** One value that is sent as shown when its box is ticked. */
function fixed(claim, value, label, help, before) {
  const box = h('input', { type: 'checkbox', name: `share-${claim}`, checked: before[claim] === value });
  return { el: checkLabel(box, strong(`${label}: ${value}`), help), read: () => box.checked ? { [claim]: value } : {} };
}

const PARTS = {
  async email(site, before) {
    const [me, { security_email: mails }] = await Promise.all([api('/api/v1/account'), getConfig()]);
    if (!me.security_email_address) return [mails ? missing('verified email address', 'Account', 'account') : missing('verified email address')];
    return [fixed('email', me.security_email_address, 'Email', `Lets ${site} write to you there and recognize you by it at other sites. The site is told that ${VERIFIED_BY[me.security_email_source]}.`, before)];
  },
  async github(site, before) {
    const { items } = await api('/api/v1/identities');
    const mine = items.filter(i => i.provider === 'github' && i.instance === 'github.com' && i.display?.login);
    if (!mine.length) return [missing('GitHub login', 'Identities', 'identities')];
    // Several linked GitHub accounts: at most one is sent.
    const parts = mine.map(i => fixed('github', i.display.login, 'GitHub', `Lets ${site} know this GitHub account is yours, with its login and number. GitHub itself confirmed it when you linked it.`, before));
    const boxes = parts.map(p => p.el.querySelector('input'));
    for (const box of boxes) box.addEventListener('change', () => { if (box.checked) for (const other of boxes) if (other !== box) other.checked = false; });
    return parts;
  },
  async profile(site, before) {
    const name = h('input', { type: 'text', name: 'share-name', maxlength: 100, autocomplete: 'name', placeholder: 'Not shared', value: before.name ?? '' });
    return [{ el: labeled('Name to share', name, `What ${site} may call you. Any name will do: nobody checks it, and the site is told so. Leave it blank to share none.`), read: () => name.value.trim() ? { name: name.value.trim() } : {} }];
  }
};

/**
 * @param {string} site the site's name, as the consent page shows it
 * @param {string[]} scopes what it asks for
 * @returns {Promise<{ el: HTMLElement|null, read: () => { share?: object } }>} `read` gives what to
 *   send, and remembers it for the next sign-in to this site
 */
export async function claimPicker(site, scopes) {
  const asked = Object.keys(PARTS).filter(scope => scopes.includes(scope));
  if (!asked.length) return { el: null, read: () => ({}) };
  const before = remembered(site);
  const parts = (await Promise.all(asked.map(scope => PARTS[scope](site, before)))).flat();
  const read = () => {
    const share = Object.assign({}, ...parts.map(p => p.read?.() ?? {}));
    remember(site, share);
    return Object.keys(share).length ? { share } : {};
  };
  const el = h('div', { id: 'share-claims', class: 'stack' },
    h('h3', {}, 'It also asks for (optional)'),
    hint(`${site} receives only what you tick or type here, and you can sign in without any of it. This browser remembers your choice for ${site}.`),
    parts.map(p => p.el));
  return { el, read };
}
