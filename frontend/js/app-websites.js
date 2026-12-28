/**
 * Where an app or agent may register other apps at hashbin.org (^gateway-register-app): the owner
 * names the websites, on the consent page and with an agent key. Without one the permission is not
 * given (src/services/app-websites.js).
 */
import { h } from './html.js';
import { labeled, checkLabel } from './help.js';

/** Is this the action that needs websites? */
export const registersApps = action => action === 'hashbin:apps:register';

// hashbin.org always counts an address here as shared; it knows of others from the apps it has.
const SHARED_HOST = /\.(github|gitlab)\.io$/;

function originFrom(text) {
  let url;
  try { url = new URL(text); } catch { throw new Error(`“${text}” is not a web address. Write it like https://you.github.io.`); }
  if (url.protocol !== 'https:') throw new Error(`“${text}” must start with https://.`);
  if (url.hostname.includes('*')) throw new Error(`“${text}” is a pattern. Name each website in full.`);
  if (url.origin !== text.replace(/\/$/, '').toLowerCase()) throw new Error(`Write ${url.origin} instead of “${text}”: apps can then use any page there.`);
  return url.origin;
}

/**
 * @param {string} who the app or key that gets the permission, as a sentence starts with it
 * @param {{ now?: { app_websites?: string[], app_websites_shared?: boolean }, needed?: boolean }} [options] what it has
 *   already, and whether a website is needed (else blank leaves the permission out)
 * @returns {{ el: HTMLElement, read: () => { app_websites?: string[], app_websites_shared?: boolean } }}
 *   `read` throws, with the field focused, when a value cannot be used
 */
export function appWebsitesField(who, { now = {}, needed = false } = {}) {
  const input = h('textarea', { name: 'app-websites', rows: 2, spellcheck: 'false', autocapitalize: 'none', placeholder: 'https://you.github.io' }, (now.app_websites ?? []).join('\n'));
  const shared = h('input', { type: 'checkbox', name: 'app-websites-shared', checked: now.app_websites_shared === true });
  const refuse = (control, message) => { control.focus(); throw new Error(message); };
  const read = () => {
    let origins;
    try { origins = [...new Set(input.value.split(/[\s,]+/).filter(Boolean).map(originFrom))]; } catch (error) { return refuse(input, error.message); }
    if (needed && !origins.length) refuse(input, 'Name at least one website, or untick hashbin:apps:register.');
    if (origins.length > 20) refuse(input, 'Name at most 20 websites.');
    const open = origins.find(origin => SHARED_HOST.test(new URL(origin).hostname));
    if (open && !shared.checked) refuse(shared, `${open} is shared by everything published there. Tick that you accept this, or remove it.`);
    return origins.length ? { app_websites: origins, app_websites_shared: shared.checked } : {};
  };
  const el = h('div', { id: 'app-websites', class: 'stack' },
    labeled('Websites its new apps may use', input, [`${who} can register apps at hashbin.org that send people back only to these addresses. One per line, https and the host only.${needed ? '' : ' Leave it blank to give every permission but this one.'}`]),
    checkLabel(shared, ' I accept shared websites', 'Tick this if an address above has other people’s pages or your other apps on it, as every github.io address does. Any page there can read what these apps keep in the browser. Without the tick, hashbin.org refuses new apps on such an address.'));
  return { el, read };
}
